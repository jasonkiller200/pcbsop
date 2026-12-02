/** M1 現場捕捉：SOP 詳情、步驟清單、拍照 + 語音、離線 outbox。 */
import { state } from "../state.js";
import { outboxAdd, outboxGetAll, syncOutbox, uuid } from "../offlineStore.js";
import { createDictation } from "../voice.js";
import { escapeHtml } from "./sopList.js";

let dictation = null;
let currentPhoto = null;
let currentSop = null;

const $ = (id) => document.getElementById(id);

function openLightbox(src) {
  $("lightbox-img").src = src;
  $("lightbox").classList.remove("hidden");
}

function showView(id) {
  $("sop-list-view").classList.add("hidden");
  $("sop-detail-view").classList.add("hidden");
  $(id).classList.remove("hidden");
}

export function showList() {
  if (dictation && $("voice-btn").classList.contains("voice-active")) dictation.stop();
  currentSop = null;
  showView("sop-list-view");
}

export async function openSop(id) {
  const res = await fetch(`/api/sops/${id}`);
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try { msg = (await res.json()).error || msg; } catch { /* 忽略 */ }
    throw new Error(msg);
  }
  const data = await res.json();
  currentSop = data.sop;
  state.steps = data.steps;
  $("sop-detail-title").textContent = currentSop.title_zh;
  $("sop-detail-badge").textContent = currentSop.status === "published" ? "已發佈" : "草稿";
  $("sop-detail-sub").textContent = currentSop.machine_model || "";
  renderSteps();
  showView("sop-detail-view");
  if (!dictation) initVoice();
}

function renderSteps() {
  const list = $("step-list");
  list.innerHTML = "";
  $("step-empty").classList.toggle("hidden", (state.steps || []).length > 0);
  for (const st of state.steps || []) {
    const item = document.createElement("div");
    item.className = "step-item";
    const photos = (st.photo_names || [])
      .map((n) => `<img class="step-thumb" src="/media/${n}" data-media="${escapeHtml(n)}" alt="">`)
      .join("");
    item.innerHTML = `
      <div class="step-item-head">
        <span class="step-seq">${st.seq}</span>
        <span class="step-item-title">${escapeHtml(st.title_zh)}</span>
        <button type="button" class="step-del" data-id="${st.id}" title="刪除此步驟">🗑</button>
      </div>
      ${st.content_zh ? `<p class="step-item-content">${escapeHtml(st.content_zh)}</p>` : ""}
      ${photos ? `<div class="step-photos">${photos}</div>` : ""}`;
    list.appendChild(item);
  }
  list.querySelectorAll(".step-del").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("刪除此步驟？（照片一併刪除）")) return;
      const res = await fetch(`/api/steps/${b.dataset.id}`, { method: "DELETE" });
      if (!res.ok) return alert("刪除失敗：HTTP " + res.status);
      await openSop(currentSop.id);
    })
  );
  list.querySelectorAll(".step-thumb").forEach((img) =>
    img.addEventListener("click", () => openLightbox(`/media/${img.dataset.media}`))
  );
}

function initVoice() {
  const btn = $("voice-btn");
  const status = $("voice-status");
  const interimEl = $("voice-interim");
  const content = $("capture-content");
  dictation = createDictation({
    onState: (on) => {
      btn.textContent = on ? "⏹ 停止語音" : "🎙 開始語音輸入";
      btn.classList.toggle("voice-active", on);
      status.textContent = on ? "聆聽中…（再按停止）" : "";
      if (!on) interimEl.classList.add("hidden");
    },
    onInterim: (interim, final) => {
      interimEl.textContent = interim;
      interimEl.classList.remove("hidden");
      content.value = final;
    },
    onFinal: (final) => {
      content.value = final;
    },
    onUnsupported: () => {
      status.textContent = "此瀏覽器不支援語音輸入（請用 Android Chrome）";
      btn.disabled = true;
    },
  });
  btn.addEventListener("click", () => {
    if (btn.classList.contains("voice-active")) {
      dictation.stop();
    } else {
      dictation.start();
    }
  });
}

// 照片
const photoInput = $("capture-photo-input");
const photoPreview = $("capture-photo-preview");
const photoRemove = $("capture-photo-remove");
photoInput.addEventListener("change", () => {
  currentPhoto = photoInput.files && photoInput.files[0] ? photoInput.files[0] : null;
  if (currentPhoto) {
    photoPreview.src = URL.createObjectURL(currentPhoto);
    photoPreview.classList.remove("hidden");
    photoRemove.classList.remove("hidden");
  } else {
    photoPreview.classList.add("hidden");
    photoRemove.classList.add("hidden");
  }
});
photoRemove.addEventListener("click", () => {
  photoInput.value = "";
  currentPhoto = null;
  photoPreview.classList.add("hidden");
  photoRemove.classList.add("hidden");
});

// 儲存步驟
async function postStep(fd) {
  const res = await fetch(`/api/sops/${currentSop.id}/steps`, { method: "POST", body: fd });
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try { msg = (await res.json()).error || msg; } catch { /* 忽略 */ }
    throw new Error(msg);
  }
}

$("capture-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("capture-title").value.trim();
  const content = $("capture-content").value.trim();
  if (!title) return;
  if (dictation) dictation.stop();

  const client_uuid = uuid();
  if (navigator.onLine) {
    const fd = new FormData();
    fd.append("title", title);
    fd.append("content", content);
    if (currentPhoto) fd.append("photo", currentPhoto, "step.jpg");
    fd.append("client_uuid", client_uuid);
    await postStep(fd);
  } else {
    await outboxAdd({
      id: client_uuid,
      sopId: currentSop.id,
      title,
      content,
      photo: currentPhoto,
      photoName: "step.jpg",
      createdAt: new Date().toISOString(),
    });
    refreshOutboxBar();
  }

  e.target.reset();
  currentPhoto = null;
  photoPreview.classList.add("hidden");
  photoRemove.classList.add("hidden");
  $("voice-interim").classList.add("hidden");
  await openSop(currentSop.id);
});

// outbox
export function refreshOutboxBar() {
  outboxGetAll()
    .then((items) => {
      state.outboxCount = items.length;
      $("outbox-bar").classList.toggle("hidden", items.length === 0);
      $("outbox-count").textContent = `${items.length} 筆待上傳（離線存於本機，重連自動同步）`;
    })
    .catch(() => {});
}

export function initOutbox() {
  $("outbox-sync-btn").addEventListener("click", async () => {
    await syncOutbox();
    refreshOutboxBar();
    if (currentSop) await openSop(currentSop.id);
  });
  window.addEventListener("online", async () => {
    state.online = true;
    await syncOutbox();
    refreshOutboxBar();
    if (currentSop) await openSop(currentSop.id);
  });
  window.addEventListener("offline", () => {
    state.online = false;
  });
  refreshOutboxBar();
}

// 燈箱關閉 / 返回
$("lightbox-close").addEventListener("click", () => $("lightbox").classList.add("hidden"));
$("lightbox").addEventListener("click", (e) => {
  if (e.target.id === "lightbox") $("lightbox").classList.add("hidden");
});
$("back-btn").addEventListener("click", showList);