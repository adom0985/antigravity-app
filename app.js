const STORAGE_KEY_API = "agy_pwa_gemini_key";
const STORAGE_CHATS = "agy_pwa_chats_v1";
const STORAGE_ACTIVE_CHAT = "agy_pwa_active_chat";
const STORAGE_MODE = "agy_pwa_mode";

let deferredInstallPrompt = null;
let currentMode = localStorage.getItem(STORAGE_MODE) || "agent";
let chats = JSON.parse(localStorage.getItem(STORAGE_CHATS) || "[]");
let activeChatId = localStorage.getItem(STORAGE_ACTIVE_CHAT) || null;
let pollHandle = null;

const el = (id) => document.getElementById(id);

// 1. Check URL #pair=... fragment for zero-typing iPhone/Android activation!
(function checkHashPairing() {
  if (window.location.hash && window.location.hash.startsWith("#pair=")) {
    try {
      const encoded = window.location.hash.slice(6);
      const decodedKey = atob(decodeURIComponent(encoded)).trim();
      if (decodedKey) {
        localStorage.setItem(STORAGE_KEY_API, decodedKey);
      }
    } catch (_) {}
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
})();

// 2. Register Service Worker for Android/Desktop Native PWA Installation
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

function getApiKey() {
  return (localStorage.getItem(STORAGE_KEY_API) || "").trim();
}

function saveChats() {
  localStorage.setItem(STORAGE_CHATS, JSON.stringify(chats));
}

function getActiveChat() {
  return chats.find((c) => c.id === activeChatId) || null;
}

function escapeHtml(str) {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMarkdown(md) {
  if (!md) return "";
  if (window.marked && typeof window.marked.parse === "function") {
    return window.marked.parse(md);
  }
  return `<div style="white-space:pre-wrap">${escapeHtml(md)}</div>`;
}

function extractHtmlBlock(text) {
  if (!text) return null;
  const match = text.match(/```html\s*([\s\S]*?)```/i);
  if (match && match[1]) return match[1].trim();
  if (text.includes("<!DOCTYPE html>") || text.includes("<html")) {
    const idx = text.indexOf("<");
    return text.slice(idx);
  }
  return null;
}

window.previewHtmlFromMsg = (msgId) => {
  const chat = getActiveChat();
  if (!chat) return;
  const msg = chat.messages.find((m) => m.id === msgId);
  if (!msg) return;
  const htmlCode = extractHtmlBlock(msg.content);
  if (!htmlCode) return;
  el("previewFrame").srcdoc = htmlCode;
  openModal("previewModal");
};

window.downloadHtmlFromMsg = (msgId) => {
  const chat = getActiveChat();
  if (!chat) return;
  const msg = chat.messages.find((m) => m.id === msgId);
  if (!msg) return;
  const htmlCode = extractHtmlBlock(msg.content) || msg.content;
  const isHtml = Boolean(extractHtmlBlock(msg.content));
  const blob = new Blob([htmlCode], { type: isHtml ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = isHtml ? "antigravity-app.html" : "antigravity-output.md";
  a.click();
};

function setRunningUI(running) {
  const pill = el("statusPill");
  const txt = el("statusText");
  const btn = el("btnSend");
  if (running) {
    pill.classList.add("running");
    txt.textContent = "⚡ ينفذ في سحابة Google الآن... (عادي تقفل الشاشة أو النت)";
    btn.textContent = "إيقاف ⏹";
    btn.classList.add("stop");
  } else {
    pill.classList.remove("running");
    txt.textContent = "سيرفر سحابي نشط — صفر استهلاك لباقتك";
    btn.textContent = "إرسال 🚀";
    btn.classList.remove("stop");
  }
}

function renderChat() {
  const chat = getActiveChat();
  const welcome = el("welcomeBox");
  const list = el("messagesList");

  if (!chat || !chat.messages.length) {
    welcome.classList.remove("hidden");
    list.innerHTML = "";
    setRunningUI(false);
    return;
  }

  welcome.classList.add("hidden");
  const scrollBox = el("chatScroll");
  const nearBottom = scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 160;

  let anyRunning = false;
  list.innerHTML = chat.messages
    .map((m) => {
      if (m.role === "user") {
        return `<div class="msg-row user"><div class="bubble">${escapeHtml(m.content)}</div></div>`;
      }
      if (m.status === "in_progress") anyRunning = true;

      const toolsHtml =
        m.tools && m.tools.length
          ? `<div class="tools-list">${m.tools
              .map((t) => `<span class="tool-badge">${escapeHtml(t)}</span>`)
              .join("")}</div>`
          : "";

      const bodyHtml = m.content
        ? renderMarkdown(m.content)
        : m.status === "in_progress"
        ? `<div class="typing-pulse">⏳ جاري تشغيل بيئة السحابة وتنفيذ المهمة في الخلفية...</div>`
        : "";

      const pulseFooter =
        m.status === "in_progress" && m.content
          ? `<div class="typing-pulse" style="margin-top:8px;">⚡ يكمل التنفيذ في سحابة Google...</div>`
          : "";

      const hasHtml = Boolean(extractHtmlBlock(m.content));
      const actionsHtml =
        m.content && m.status !== "in_progress"
          ? `<div class="code-actions">
              ${
                hasHtml
                  ? `<button class="mini-btn" onclick="previewHtmlFromMsg('${m.id}')">👁️ معاينة الموقع لايف</button>`
                  : ""
              }
              <button class="mini-btn" onclick="downloadHtmlFromMsg('${m.id}')">⬇️ تحميل النتيجة</button>
             </div>`
          : "";

      return `<div class="msg-row assistant"><div class="bubble">${toolsHtml}${bodyHtml}${pulseFooter}${actionsHtml}</div></div>`;
    })
    .join("");

  setRunningUI(anyRunning);
  if (nearBottom) scrollBox.scrollTop = scrollBox.scrollHeight;
}

function parseInteractionPayload(data) {
  const texts = [];
  const tools = [];

  if (typeof data.output_text === "string" && data.output_text.trim()) {
    texts.push(data.output_text);
  } else if (Array.isArray(data.steps)) {
    for (const step of data.steps) {
      if (step.type === "user_input") continue;
      if (step.type === "function_call" || step.type === "tool_call") {
        tools.push(`⚙️ ${step.name || "أداة سحابية"}`);
      }
      if (Array.isArray(step.content)) {
        for (const part of step.content) {
          if (part.type === "text" && part.text) {
            texts.push(part.text);
          } else if (part.type === "code_execution_call" || part.executable_code) {
            tools.push("🐍 تنفيذ كود على السحابة");
          } else if (part.type === "thought") {
            tools.push("🧠 تفكير وتحليل");
          }
        }
      }
    }
  } else if (Array.isArray(data.outputs)) {
    for (const out of data.outputs) {
      if (out.text) texts.push(out.text);
    }
  }

  return {
    text: texts.join("\n\n").trim(),
    tools: [...new Set(tools)],
    status: data.status || "completed",
    environmentId: data.environment_id || null,
    id: data.id || null,
  };
}

async function createCloudInteraction(prompt, mode, prevId, envId, apiKey) {
  const headers = {
    "Content-Type": "application/json",
    "x-goog-api-key": apiKey,
    "Api-Revision": "2026-05-20",
  };

  let body;
  if (mode === "agent") {
    body = {
      agent: "antigravity-preview-09-2026",
      input: prompt,
      environment: envId || "remote",
      background: true,
    };
    if (prevId) body.previous_interaction_id = prevId;
  } else if (mode === "deep") {
    body = {
      agent: "deep-research-preview-04-2026",
      input: prompt,
      background: true,
    };
    if (prevId) body.previous_interaction_id = prevId;
  } else {
    body = {
      model: "gemini-4-hydrogen",
      input: prompt,
      system_instruction: "أنت مساعد أنتي جرافيتي الذكي. أجب بوضوح باللغة العربية ونفّذ المطلوب بدقة.",
      tools: [{ type: "google_search" }, { type: "code_execution" }],
      background: true,
    };
    if (prevId) body.previous_interaction_id = prevId;
  }

  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    // Automatic fallback to gemini-4-hydrogen if preview agent isn't enabled on key
    if (mode === "agent") {
      return createCloudInteraction(prompt, "fast", null, null, apiKey);
    }
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || `HTTP ${res.status}`);
  }
  return res.json();
}

async function pollPendingInteractions() {
  if (pollHandle) {
    clearTimeout(pollHandle);
    pollHandle = null;
  }
  const apiKey = getApiKey();
  if (!apiKey) return;

  let stillInProgress = false;

  for (const chat of chats) {
    for (const msg of chat.messages) {
      if (msg.role === "assistant" && msg.status === "in_progress" && msg.interactionId) {
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(msg.interactionId)}`,
            {
              headers: {
                "x-goog-api-key": apiKey,
                "Api-Revision": "2026-05-20",
              },
            }
          );
          if (!res.ok) {
            stillInProgress = true;
            continue;
          }
          el("offlineBanner").classList.add("hidden");
          const data = await res.json();
          const parsed = parseInteractionPayload(data);
          if (parsed.text) msg.content = parsed.text;
          if (parsed.tools.length) msg.tools = parsed.tools;

          if (parsed.status === "in_progress" || parsed.status === "queued") {
            stillInProgress = true;
          } else if (parsed.status === "failed" || parsed.status === "cancelled") {
            msg.status = parsed.status;
            if (!msg.content) {
              msg.content = parsed.status === "cancelled" ? "⏹ تم إيقاف المهمة." : "❌ تعذّر إكمال المهمة على السحابة.";
            }
          } else {
            msg.status = "completed";
            chat.lastInteractionId = msg.interactionId;
            chat.lastMode = msg.mode;
            if (parsed.environmentId) chat.envId = parsed.environmentId;
          }
          saveChats();
        } catch (_) {
          el("offlineBanner").classList.remove("hidden");
          stillInProgress = true;
        }
      }
    }
  }

  renderChat();
  if (stillInProgress) {
    pollHandle = setTimeout(pollPendingInteractions, 2500);
  }
}

async function handleSendOrStop() {
  const apiKey = getApiKey();
  if (!apiKey) {
    openModal("settingsModal");
    return;
  }

  let chat = getActiveChat();
  const runningMsg = chat?.messages.find((m) => m.status === "in_progress" && m.interactionId);
  if (runningMsg) {
    try {
      await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(runningMsg.interactionId)}:cancel`,
        {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Api-Revision": "2026-05-20" },
        }
      );
    } catch (_) {}
    runningMsg.status = "cancelled";
    runningMsg.content = (runningMsg.content || "") + "\n\n⏹ *[تم إيقاف المهمة]*";
    saveChats();
    renderChat();
    return;
  }

  const input = el("promptInput");
  const prompt = input.value.trim();
  if (!prompt) return;

  if (!chat) {
    chat = {
      id: "chat_" + Date.now(),
      title: prompt.slice(0, 42),
      messages: [],
      lastInteractionId: null,
      lastMode: currentMode,
      envId: null,
    };
    chats.unshift(chat);
    activeChatId = chat.id;
    localStorage.setItem(STORAGE_ACTIVE_CHAT, activeChatId);
  }

  input.value = "";
  input.style.height = "auto";

  const userMsg = { id: "u_" + Date.now(), role: "user", content: prompt, status: "completed" };
  const botMsg = {
    id: "a_" + (Date.now() + 1),
    role: "assistant",
    content: "",
    tools: [currentMode === "agent" ? "☁️ بيئة Linux السحابية" : currentMode === "deep" ? "🔬 بحث سحابي عميق" : "⚡ سحابة Gemini 4"],
    status: "in_progress",
    mode: currentMode,
    interactionId: null,
  };

  chat.messages.push(userMsg, botMsg);
  saveChats();
  renderChat();

  try {
    const canChain = chat.lastInteractionId && chat.lastMode === currentMode;
    const created = await createCloudInteraction(
      prompt,
      currentMode,
      canChain ? chat.lastInteractionId : null,
      canChain ? chat.envId : null,
      apiKey
    );
    botMsg.interactionId = created.id;
    const parsed = parseInteractionPayload(created);
    if (parsed.text) botMsg.content = parsed.text;
    if (created.status && created.status !== "in_progress" && created.status !== "queued") {
      botMsg.status = "completed";
      chat.lastInteractionId = created.id;
      chat.lastMode = currentMode;
      if (parsed.environmentId) chat.envId = parsed.environmentId;
    }
    saveChats();
    renderChat();
    if (botMsg.status === "in_progress") {
      pollHandle = setTimeout(pollPendingInteractions, 2000);
    }
  } catch (err) {
    botMsg.status = "failed";
    botMsg.content = `❌ **خطأ في الاتصال بالسحابة:**\n\`\`\`\n${err.message || err}\n\`\`\``;
    saveChats();
    renderChat();
  }
}

function buildPairingUrl() {
  const base = window.location.origin + window.location.pathname;
  const includeKey = el("chkIncludeKey")?.checked;
  const key = getApiKey();
  if (includeKey && key) {
    return `${base}#pair=${encodeURIComponent(btoa(key))}`;
  }
  return base;
}

function renderQrCode() {
  const box = el("qrContainer");
  if (!box || typeof window.qrcode !== "function") return;
  const url = buildPairingUrl();
  const qr = window.qrcode(0, "M");
  qr.addData(url);
  qr.make();
  box.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2 });
}

function setupInstallBanners() {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

  if (isStandalone) return;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    el("installBarText").textContent = "📲 ثبّت أنتي جرافيتي كتطبيق على جهازك الآن بضغطة واحدة!";
    el("btnInstallNow").textContent = "تثبيت التطبيق 📲";
    el("installBar").classList.remove("hidden");
    el("btnDirectInstallModal").classList.remove("hidden");
  });

  if (isIOS) {
    el("installBarText").textContent = "🍏 لتثبيته على الآيفون: اضغط مشاركة ⬆️ بالأسفل ثم «إضافة إلى الشاشة الرئيسية»";
    el("btnInstallNow").textContent = "الطريقة 👈";
    el("installBar").classList.remove("hidden");
  }

  const triggerInstall = async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === "accepted") {
        el("installBar").classList.add("hidden");
        el("btnDirectInstallModal").classList.add("hidden");
      }
      deferredInstallPrompt = null;
    } else {
      renderQrCode();
      openModal("phonesModal");
    }
  };

  el("btnInstallNow").addEventListener("click", triggerInstall);
  el("btnDirectInstallModal").addEventListener("click", triggerInstall);
}

function openModal(id) {
  el(id).classList.remove("hidden");
}

function closeModal(id) {
  el(id).classList.add("hidden");
}

function renderChatsList() {
  const box = el("chatsContainer");
  if (!chats.length) {
    box.innerHTML = `<p style="text-align:center;color:#94a3b8;">لا توجد محادثات بعد.</p>`;
    return;
  }
  box.innerHTML = chats
    .map(
      (c) => `
      <div class="list-item">
        <div class="list-item-title" onclick="switchChat('${c.id}')">💬 ${escapeHtml(c.title)}</div>
        <button class="icon-btn" onclick="removeChat('${c.id}')">🗑️</button>
      </div>`
    )
    .join("");
}

window.switchChat = (id) => {
  activeChatId = id;
  localStorage.setItem(STORAGE_ACTIVE_CHAT, id);
  closeModal("chatsModal");
  renderChat();
};

window.removeChat = (id) => {
  chats = chats.filter((c) => c.id !== id);
  if (activeChatId === id) {
    activeChatId = chats[0]?.id || null;
    localStorage.setItem(STORAGE_ACTIVE_CHAT, activeChatId || "");
  }
  saveChats();
  renderChatsList();
  renderChat();
};

function init() {
  document.querySelectorAll("[data-close]").forEach((b) =>
    b.addEventListener("click", () => closeModal(b.dataset.close))
  );

  document.querySelectorAll(".mode-chip").forEach((chip) => {
    if (chip.dataset.mode === currentMode) chip.classList.add("active");
    else chip.classList.remove("active");
    chip.addEventListener("click", () => {
      currentMode = chip.dataset.mode;
      localStorage.setItem(STORAGE_MODE, currentMode);
      document.querySelectorAll(".mode-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
    });
  });

  document.querySelectorAll(".chip-card").forEach((card) => {
    card.addEventListener("click", () => {
      el("promptInput").value = card.dataset.prompt;
      handleSendOrStop();
    });
  });

  const input = el("promptInput");
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 130) + "px";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.innerWidth > 768) {
      e.preventDefault();
      handleSendOrStop();
    }
  });

  el("btnSend").addEventListener("click", handleSendOrStop);
  el("btnChats").addEventListener("click", () => {
    renderChatsList();
    openModal("chatsModal");
  });

  const startFreshChat = () => {
    activeChatId = null;
    localStorage.removeItem(STORAGE_ACTIVE_CHAT);
    closeModal("chatsModal");
    renderChat();
  };
  el("btnNewChat").addEventListener("click", startFreshChat);
  el("btnNewQuick").addEventListener("click", startFreshChat);

  el("btnPhones").addEventListener("click", () => {
    renderQrCode();
    openModal("phonesModal");
  });
  el("chkIncludeKey").addEventListener("change", renderQrCode);
  el("btnCopyAppLink").addEventListener("click", async () => {
    await navigator.clipboard.writeText(buildPairingUrl());
    el("btnCopyAppLink").textContent = "✅ تم نسخ الرابط الجاهز!";
    setTimeout(() => (el("btnCopyAppLink").textContent = "🔗 نسخ رابط التطبيق لإرساله واتساب/تيليجرام"), 2200);
  });

  el("btnSettings").addEventListener("click", () => {
    const k = getApiKey();
    el("currentKeyStatus").textContent = k ? `✅ مفعّل حالياً (${k.slice(0, 6)}...${k.slice(-4)})` : "";
    openModal("settingsModal");
  });

  el("btnSaveKey").addEventListener("click", () => {
    const val = el("apiKeyInput").value.trim();
    if (!val) return alert("الصق المفتاح أولاً");
    localStorage.setItem(STORAGE_KEY_API, val);
    el("apiKeyInput").value = "";
    closeModal("settingsModal");
    renderQrCode();
    openModal("phonesModal");
  });

  window.addEventListener("online", () => {
    el("offlineBanner").classList.add("hidden");
    pollPendingInteractions();
  });
  window.addEventListener("offline", () => {
    el("offlineBanner").classList.remove("hidden");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") pollPendingInteractions();
  });

  setupInstallBanners();
  renderChat();
  pollPendingInteractions();

  if (!getApiKey()) {
    openModal("settingsModal");
  }
}

init();
