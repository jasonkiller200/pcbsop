/**
 * 原生 HTML5 Canvas 圖片標註與裁切編輯器（零外部套件依賴、支援滑鼠與手機觸控 Pointer Events）：
 * - 工具：箭頭 (arrow)、畫圈/橢圓 (circle)、畫框 (rect)、底襯文字框 (text)、遞增序號章 (callout)、框選裁切 (crop)
 * - 動作：順時針旋轉 90°、復原 (Undo / Ctrl+Z)、重做 (Redo / Ctrl+Y)、清除標記
 * - 樣式：5 組高對比工程色盤 + S / M / L 三段粗細與字級（依圖片解析度等比例縮放）
 * - 儲存：儲存覆蓋（Copy-on-Write 新檔名）或另存新圖
 */
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { promptModal } from "./modal.js";
import { t } from "./i18n.js";

const MAX_CANVAS_DIM = 2048;

const COLORS = [
  { id: "red", hex: "#ef4444", textHex: "#fca5a5", onFill: "#ffffff" },
  { id: "yellow", hex: "#facc15", textHex: "#fde047", onFill: "#0f172a" },
  { id: "green", hex: "#10b981", textHex: "#6ee7b7", onFill: "#ffffff" },
  { id: "blue", hex: "#3b82f6", textHex: "#93c5fd", onFill: "#ffffff" },
  { id: "white", hex: "#ffffff", textHex: "#ffffff", onFill: "#0f172a" },
];

const SIZES = [
  { id: "sm", labelKey: "annSizeSm", stroke: 3.5, font: 22, calloutR: 17 },
  { id: "md", labelKey: "annSizeMd", stroke: 6, font: 30, calloutR: 23 },
  { id: "lg", labelKey: "annSizeLg", stroke: 9.5, font: 40, calloutR: 30 },
];

function getColorSpec(hex) {
  return COLORS.find((c) => c.hex === hex) || COLORS[0];
}

function getSizeSpec(id) {
  return SIZES.find((s) => s.id === id) || SIZES[1];
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("圖片載入失敗"));
    img.src = src;
  });
}

function createInitialBaseCanvas(img) {
  let w = img.naturalWidth || img.width || 800;
  let h = img.naturalHeight || img.height || 600;
  if (w > MAX_CANVAS_DIM || h > MAX_CANVAS_DIM) {
    const ratio = Math.min(MAX_CANVAS_DIM / w, MAX_CANVAS_DIM / h);
    w = Math.max(1, Math.round(w * ratio));
    h = Math.max(1, Math.round(h * ratio));
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function cloneShapes(shapes) {
  return shapes.map((s) => ({ ...s }));
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawShape(ctx, shape, scaleRef) {
  const colorSpec = getColorSpec(shape.color);
  const sizeSpec = getSizeSpec(shape.size);
  const lw = Math.max(2, sizeSpec.stroke * scaleRef);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (shape.type === "arrow") {
    const dx = shape.x2 - shape.x1;
    const dy = shape.y2 - shape.y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 2) {
      ctx.restore();
      return;
    }
    const headLen = Math.max(lw * 3.4, 14 * scaleRef);
    const angle = Math.atan2(dy, dx);
    const shaftEndX = shape.x2 - Math.cos(angle) * (headLen * 0.55);
    const shaftEndY = shape.y2 - Math.sin(angle) * (headLen * 0.55);

    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 4 * scaleRef;
    ctx.strokeStyle = shape.color;
    ctx.fillStyle = shape.color;
    ctx.lineWidth = lw;

    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(shape.x2, shape.y2);
    ctx.lineTo(
      shape.x2 - headLen * Math.cos(angle - Math.PI / 6.5),
      shape.y2 - headLen * Math.sin(angle - Math.PI / 6.5)
    );
    ctx.lineTo(
      shape.x2 - headLen * Math.cos(angle + Math.PI / 6.5),
      shape.y2 - headLen * Math.sin(angle + Math.PI / 6.5)
    );
    ctx.closePath();
    ctx.fill();
  } else if (shape.type === "rect") {
    const x = Math.min(shape.x1, shape.x2);
    const y = Math.min(shape.y1, shape.y2);
    const w = Math.abs(shape.x2 - shape.x1);
    const h = Math.abs(shape.y2 - shape.y1);
    if (w >= 2 && h >= 2) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 4 * scaleRef;
      ctx.strokeStyle = shape.color;
      ctx.lineWidth = lw;
      drawRoundedRect(ctx, x, y, w, h, Math.max(4, 6 * scaleRef));
      ctx.stroke();
    }
  } else if (shape.type === "circle") {
    const cx = (shape.x1 + shape.x2) / 2;
    const cy = (shape.y1 + shape.y2) / 2;
    const rx = Math.abs(shape.x2 - shape.x1) / 2;
    const ry = Math.abs(shape.y2 - shape.y1) / 2;
    if (rx >= 2 && ry >= 2) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 4 * scaleRef;
      ctx.strokeStyle = shape.color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (shape.type === "callout") {
    const r = Math.max(13, sizeSpec.calloutR * scaleRef);
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 5 * scaleRef;
    ctx.fillStyle = shape.color;
    ctx.strokeStyle = colorSpec.onFill === "#ffffff" ? "#ffffff" : "#0f172a";
    ctx.lineWidth = Math.max(2, 2.6 * scaleRef);
    ctx.beginPath();
    ctx.arc(shape.x, shape.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.fillStyle = colorSpec.onFill;
    ctx.font = `700 ${Math.round(r * 1.15)}px "JetBrains Mono", "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(shape.num), shape.x, shape.y + r * 0.04);
  } else if (shape.type === "text") {
    const fontPx = Math.max(14, Math.round(sizeSpec.font * scaleRef));
    const lines = String(shape.text || "").split(/\r?\n/);
    ctx.font = `700 ${fontPx}px "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
    const padX = Math.round(fontPx * 0.48);
    const padY = Math.round(fontPx * 0.34);
    const lineH = Math.round(fontPx * 1.28);
    let maxW = 0;
    for (const ln of lines) {
      const m = ctx.measureText(ln).width;
      if (m > maxW) maxW = m;
    }
    const boxW = maxW + padX * 2;
    const boxH = lines.length * lineH + padY * 2;
    const bx = Math.max(4, Math.min(ctx.canvas.width - boxW - 4, shape.x));
    const by = Math.max(4, Math.min(ctx.canvas.height - boxH - 4, shape.y - boxH / 2));

    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 6 * scaleRef;
    ctx.fillStyle = "rgba(11, 17, 32, 0.86)";
    ctx.strokeStyle = shape.color;
    ctx.lineWidth = Math.max(2, 2.4 * scaleRef);
    drawRoundedRect(ctx, bx, by, boxW, boxH, Math.max(5, 8 * scaleRef));
    ctx.fill();
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.fillStyle = colorSpec.textHex;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, bx + padX, by + padY + idx * lineH);
    });
  }

  ctx.restore();
}

function drawCropOverlay(ctx, cropRect, scaleRef) {
  if (!cropRect) return;
  const x = Math.min(cropRect.x1, cropRect.x2);
  const y = Math.min(cropRect.y1, cropRect.y2);
  const w = Math.abs(cropRect.x2 - cropRect.x1);
  const h = Math.abs(cropRect.y2 - cropRect.y1);
  if (w < 4 || h < 4) return;

  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  ctx.save();
  ctx.fillStyle = "rgba(2, 6, 23, 0.58)";
  ctx.fillRect(0, 0, cw, y);
  ctx.fillRect(0, y + h, cw, ch - (y + h));
  ctx.fillRect(0, y, x, h);
  ctx.fillRect(x + w, y, cw - (x + w), h);

  ctx.strokeStyle = "#34d399";
  ctx.lineWidth = Math.max(2, 2.5 * scaleRef);
  ctx.setLineDash([8 * scaleRef, 5 * scaleRef]);
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

export async function openPhotoAnnotator({ src, onSave, showToast }) {
  let img;
  try {
    img = await loadImage(src);
  } catch (err) {
    if (showToast) showToast(err.message, true);
    return;
  }

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  let history = [
    {
      baseCanvas: createInitialBaseCanvas(img),
      shapes: [],
      nextCallout: 1,
    },
  ];
  let histIdx = 0;

  let currentTool = "arrow"; // 'arrow' | 'circle' | 'rect' | 'text' | 'callout' | 'crop'
  let currentColor = COLORS[0].hex;
  let currentSize = "md";
  let draftShape = null;
  let cropRect = null;
  let activePointerId = null;
  let saving = false;

  const curState = () => history[histIdx];
  const pushState = (next) => {
    history = history.slice(0, histIdx + 1);
    history.push(next);
    histIdx = history.length - 1;
  };

  const backdrop = document.createElement("div");
  backdrop.className = "ann-backdrop";

  const toolsDef = [
    { id: "arrow", iconName: "arrowUpRight", labelKey: "annToolArrow" },
    { id: "circle", iconName: "circle", labelKey: "annToolCircle" },
    { id: "rect", iconName: "rect", labelKey: "annToolRect" },
    { id: "text", iconName: "type", labelKey: "annToolText" },
    { id: "callout", iconName: "callout", labelKey: "annToolCallout" },
    { id: "crop", iconName: "crop", labelKey: "annToolCrop" },
  ];

  const toolsHtml = toolsDef
    .map(
      (tl) =>
        `<button type="button" class="ann-tool-btn${tl.id === currentTool ? " active" : ""}" data-tool="${tl.id}" aria-pressed="${tl.id === currentTool ? "true" : "false"}" title="${escapeHtml(t(tl.labelKey))}">${icon(tl.iconName, 16)}<span>${escapeHtml(t(tl.labelKey))}</span></button>`
    )
    .join("");

  const colorsHtml = COLORS.map(
    (c) =>
      `<button type="button" class="ann-color-swatch${c.hex === currentColor ? " active" : ""}" data-color="${c.hex}" style="--swatch:${c.hex}" aria-label="${escapeHtml(t("annColorLabel"))} ${c.id}" aria-pressed="${c.hex === currentColor ? "true" : "false"}"></button>`
  ).join("");

  const sizesHtml = SIZES.map(
    (s) =>
      `<button type="button" class="ann-size-btn${s.id === currentSize ? " active" : ""}" data-size="${s.id}" aria-pressed="${s.id === currentSize ? "true" : "false"}">${escapeHtml(t(s.labelKey))}</button>`
  ).join("");

  backdrop.innerHTML = `
    <div class="ann-dialog" role="dialog" aria-modal="true" aria-labelledby="ann-dialog-title">
      <div class="ann-head">
        <h3 id="ann-dialog-title" class="ann-title">${icon("edit", 17)}<span>${escapeHtml(t("annModalTitle"))}</span></h3>
        <div class="ann-head-actions">
          <button type="button" id="ann-rotate-btn" class="ann-act-btn" title="${escapeHtml(t("annRotate90"))}">${icon("rotateCw", 16)}<span>${escapeHtml(t("annRotate90"))}</span></button>
          <button type="button" id="ann-undo-btn" class="ann-act-btn" title="${escapeHtml(t("annUndo"))}" disabled>${icon("undo", 16)}<span>${escapeHtml(t("annUndo"))}</span></button>
          <button type="button" id="ann-redo-btn" class="ann-act-btn" title="${escapeHtml(t("annRedo"))}" disabled>${icon("redo", 16)}<span>${escapeHtml(t("annRedo"))}</span></button>
          <button type="button" id="ann-clear-btn" class="ann-act-btn" title="${escapeHtml(t("annClear"))}" disabled>${icon("trash", 15)}<span>${escapeHtml(t("annClear"))}</span></button>
          <button type="button" id="ann-close-btn" class="ann-close-btn" aria-label="${escapeHtml(t("closeBtnLabel"))}" title="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
        </div>
      </div>

      <div class="ann-toolbar">
        <div class="ann-tool-group" role="group" aria-label="Tools">${toolsHtml}</div>
        <div class="ann-style-group">
          <div class="ann-swatches" role="group" aria-label="${escapeHtml(t("annColorLabel"))}">${colorsHtml}</div>
          <div class="ann-sizes" role="group" aria-label="${escapeHtml(t("annSizeLabel"))}">${sizesHtml}</div>
        </div>
      </div>

      <div id="ann-crop-bar" class="ann-crop-bar hidden">
        <span class="ann-crop-hint">${escapeHtml(t("annCropHint"))}</span>
        <div class="ann-crop-actions">
          <button type="button" id="ann-crop-apply" class="btn-cta" disabled>${icon("check", 15)}<span>${escapeHtml(t("annCropApply"))}</span></button>
          <button type="button" id="ann-crop-cancel" class="btn-ghost">${escapeHtml(t("annCropCancel"))}</button>
        </div>
      </div>

      <div class="ann-stage">
        <canvas id="ann-canvas" class="ann-canvas"></canvas>
      </div>

      <div class="ann-foot">
        <button type="button" id="ann-cancel-btn" class="btn-ghost">${escapeHtml(t("cancel"))}</button>
        <div class="ann-save-group">
          <button type="button" id="ann-save-copy-btn" class="btn-ghost">${icon("plus", 15)}<span>${escapeHtml(t("annSaveCopyBtn"))}</span></button>
          <button type="button" id="ann-save-replace-btn" class="btn-cta">${icon("save", 15)}<span id="ann-save-replace-label">${escapeHtml(t("annSaveReplaceBtn"))}</span></button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const dialog = backdrop.querySelector(".ann-dialog");
  const canvas = backdrop.querySelector("#ann-canvas");
  const ctx = canvas.getContext("2d");
  const undoBtn = backdrop.querySelector("#ann-undo-btn");
  const redoBtn = backdrop.querySelector("#ann-redo-btn");
  const clearBtn = backdrop.querySelector("#ann-clear-btn");
  const rotateBtn = backdrop.querySelector("#ann-rotate-btn");
  const cropBar = backdrop.querySelector("#ann-crop-bar");
  const cropApplyBtn = backdrop.querySelector("#ann-crop-apply");
  const cropCancelBtn = backdrop.querySelector("#ann-crop-cancel");
  const saveReplaceBtn = backdrop.querySelector("#ann-save-replace-btn");
  const saveReplaceLabel = backdrop.querySelector("#ann-save-replace-label");
  const saveCopyBtn = backdrop.querySelector("#ann-save-copy-btn");
  const cancelBtn = backdrop.querySelector("#ann-cancel-btn");
  const closeBtn = backdrop.querySelector("#ann-close-btn");

  function getScaleRef() {
    const b = curState().baseCanvas;
    return Math.max(0.6, Math.max(b.width, b.height) / 1000);
  }

  function renderCanvas({ includeCropOverlay = true } = {}) {
    const st = curState();
    if (canvas.width !== st.baseCanvas.width || canvas.height !== st.baseCanvas.height) {
      canvas.width = st.baseCanvas.width;
      canvas.height = st.baseCanvas.height;
    }
    const scaleRef = getScaleRef();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(st.baseCanvas, 0, 0);
    for (const sh of st.shapes) {
      drawShape(ctx, sh, scaleRef);
    }
    if (draftShape) {
      drawShape(ctx, draftShape, scaleRef);
    }
    if (includeCropOverlay && currentTool === "crop" && cropRect) {
      drawCropOverlay(ctx, cropRect, scaleRef);
    }
  }

  function syncToolbarState() {
    const st = curState();
    undoBtn.disabled = saving || histIdx <= 0;
    redoBtn.disabled = saving || histIdx >= history.length - 1;
    clearBtn.disabled = saving || st.shapes.length === 0;
    rotateBtn.disabled = saving;
    saveReplaceBtn.disabled = saving;
    saveCopyBtn.disabled = saving;
    cancelBtn.disabled = saving;

    backdrop.querySelectorAll(".ann-tool-btn").forEach((b) => {
      const active = b.dataset.tool === currentTool;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    backdrop.querySelectorAll(".ann-color-swatch").forEach((b) => {
      const active = b.dataset.color === currentColor;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    backdrop.querySelectorAll(".ann-size-btn").forEach((b) => {
      const active = b.dataset.size === currentSize;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const isCrop = currentTool === "crop";
    cropBar.classList.toggle("hidden", !isCrop);
    if (isCrop) {
      const validCrop =
        cropRect &&
        Math.abs(cropRect.x2 - cropRect.x1) >= 24 &&
        Math.abs(cropRect.y2 - cropRect.y1) >= 24;
      cropApplyBtn.disabled = !validCrop || saving;
    }
  }

  function toCanvasPoint(e) {
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, rect.width);
    const sy = canvas.height / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * sx)),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * sy)),
    };
  }

  // 工具、顏色、粗細切換
  backdrop.querySelectorAll(".ann-tool-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentTool = btn.dataset.tool;
      cropRect = null;
      draftShape = null;
      syncToolbarState();
      renderCanvas();
    });
  });

  backdrop.querySelectorAll(".ann-color-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentColor = btn.dataset.color;
      syncToolbarState();
    });
  });

  backdrop.querySelectorAll(".ann-size-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSize = btn.dataset.size;
      syncToolbarState();
    });
  });

  // 復原 / 重做 / 清除 / 旋轉 90°
  function doUndo() {
    if (histIdx <= 0 || saving) return;
    histIdx--;
    cropRect = null;
    syncToolbarState();
    renderCanvas();
  }

  function doRedo() {
    if (histIdx >= history.length - 1 || saving) return;
    histIdx++;
    cropRect = null;
    syncToolbarState();
    renderCanvas();
  }

  undoBtn.addEventListener("click", doUndo);
  redoBtn.addEventListener("click", doRedo);

  clearBtn.addEventListener("click", () => {
    const st = curState();
    if (!st.shapes.length || saving) return;
    pushState({
      baseCanvas: st.baseCanvas,
      shapes: [],
      nextCallout: 1,
    });
    syncToolbarState();
    renderCanvas();
  });

  rotateBtn.addEventListener("click", () => {
    if (saving) return;
    const st = curState();
    const oldW = st.baseCanvas.width;
    const oldH = st.baseCanvas.height;
    const rot = document.createElement("canvas");
    rot.width = oldH;
    rot.height = oldW;
    const rctx = rot.getContext("2d");
    rctx.translate(oldH, 0);
    rctx.rotate(Math.PI / 2);
    rctx.drawImage(st.baseCanvas, 0, 0);

    const rotatedShapes = st.shapes.map((sh) => {
      if (sh.type === "arrow" || sh.type === "rect" || sh.type === "circle") {
        return {
          ...sh,
          x1: oldH - sh.y1,
          y1: sh.x1,
          x2: oldH - sh.y2,
          y2: sh.x2,
        };
      }
      return {
        ...sh,
        x: oldH - sh.y,
        y: sh.x,
      };
    });

    cropRect = null;
    pushState({
      baseCanvas: rot,
      shapes: rotatedShapes,
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  });

  // 裁切套用 / 取消
  cropApplyBtn.addEventListener("click", () => {
    if (!cropRect || saving) return;
    const x = Math.round(Math.min(cropRect.x1, cropRect.x2));
    const y = Math.round(Math.min(cropRect.y1, cropRect.y2));
    const w = Math.round(Math.abs(cropRect.x2 - cropRect.x1));
    const h = Math.round(Math.abs(cropRect.y2 - cropRect.y1));
    if (w < 24 || h < 24) return;

    // 先將目前底圖 + 已畫標註合併後再裁切，保留框內標註
    renderCanvas({ includeCropOverlay: false });
    const cropped = document.createElement("canvas");
    cropped.width = w;
    cropped.height = h;
    cropped.getContext("2d").drawImage(canvas, x, y, w, h, 0, 0, w, h);

    const st = curState();
    cropRect = null;
    currentTool = "arrow";
    pushState({
      baseCanvas: cropped,
      shapes: [],
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  });

  cropCancelBtn.addEventListener("click", () => {
    cropRect = null;
    currentTool = "arrow";
    syncToolbarState();
    renderCanvas();
  });

  // Canvas Pointer Events（滑鼠 + 觸控統一處理）
  canvas.addEventListener("pointerdown", async (e) => {
    if (saving) return;
    if (e.button !== undefined && e.button !== 0) return;
    const pt = toCanvasPoint(e);

    if (currentTool === "callout") {
      e.preventDefault();
      const st = curState();
      const nextShapes = cloneShapes(st.shapes);
      nextShapes.push({
        type: "callout",
        x: pt.x,
        y: pt.y,
        num: st.nextCallout,
        color: currentColor,
        size: currentSize,
      });
      pushState({
        baseCanvas: st.baseCanvas,
        shapes: nextShapes,
        nextCallout: st.nextCallout + 1,
      });
      syncToolbarState();
      renderCanvas();
      return;
    }

    if (currentTool === "text") {
      e.preventDefault();
      const textVal = await promptModal({
        title: t("annTextPromptTitle"),
        message: t("annTextPromptMsg"),
        placeholder: t("annTextPlaceholder"),
        defaultValue: "",
        confirmText: t("createBtn"),
        cancelText: t("cancel"),
      });
      if (!textVal || !textVal.trim()) return;
      const st = curState();
      const nextShapes = cloneShapes(st.shapes);
      nextShapes.push({
        type: "text",
        x: pt.x,
        y: pt.y,
        text: textVal.trim(),
        color: currentColor,
        size: currentSize,
      });
      pushState({
        baseCanvas: st.baseCanvas,
        shapes: nextShapes,
        nextCallout: st.nextCallout,
      });
      syncToolbarState();
      renderCanvas();
      return;
    }

    e.preventDefault();
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch { /* ignore */ }

    if (currentTool === "crop") {
      cropRect = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      syncToolbarState();
      renderCanvas();
    } else {
      draftShape = {
        type: currentTool,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color: currentColor,
        size: currentSize,
      };
      renderCanvas();
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const pt = toCanvasPoint(e);
    if (currentTool === "crop" && cropRect) {
      cropRect.x2 = pt.x;
      cropRect.y2 = pt.y;
      syncToolbarState();
      renderCanvas();
    } else if (draftShape) {
      draftShape.x2 = pt.x;
      draftShape.y2 = pt.y;
      renderCanvas();
    }
  });

  function finishPointer(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }
    activePointerId = null;

    if (currentTool === "crop") {
      syncToolbarState();
      renderCanvas();
      return;
    }

    if (draftShape) {
      const dist = Math.hypot(draftShape.x2 - draftShape.x1, draftShape.y2 - draftShape.y1);
      const committed = draftShape;
      draftShape = null;
      if (dist >= 6) {
        const st = curState();
        const nextShapes = cloneShapes(st.shapes);
        nextShapes.push(committed);
        pushState({
          baseCanvas: st.baseCanvas,
          shapes: nextShapes,
          nextCallout: st.nextCallout,
        });
      }
      syncToolbarState();
      renderCanvas();
    }
  }

  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);

  // 關閉與鍵盤快捷鍵 / Focus Trap
  function closeEditor() {
    if (saving) return;
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (prevFocus && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  }

  function onKeyDown(e) {
    // 若上層開啟了文字輸入 promptModal，讓上層先處理
    if (document.querySelector(".modal-backdrop")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeEditor();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      doUndo();
      return;
    }
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))
    ) {
      e.preventDefault();
      doRedo();
      return;
    }
    if (e.key === "Tab") {
      const focusables = Array.from(
        dialog.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => !el.closest(".hidden"));
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  document.addEventListener("keydown", onKeyDown, true);
  closeBtn.addEventListener("click", closeEditor);
  cancelBtn.addEventListener("click", closeEditor);

  async function handleExport(mode) {
    if (saving) return;
    saving = true;
    cropRect = null;
    draftShape = null;
    renderCanvas({ includeCropOverlay: false });
    saveReplaceLabel.textContent = t("annSavingBtn");
    syncToolbarState();

    try {
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("匯出圖片失敗"))),
          "image/jpeg",
          0.92
        );
      });
      await onSave(blob, mode);
      saving = false;
      closeEditor();
    } catch (err) {
      saving = false;
      saveReplaceLabel.textContent = t("annSaveReplaceBtn");
      syncToolbarState();
      if (showToast) showToast(t("photoAnnotateFailedToast", { msg: err.message }), true);
    }
  }

  saveReplaceBtn.addEventListener("click", () => handleExport("replace"));
  saveCopyBtn.addEventListener("click", () => handleExport("copy"));

  syncToolbarState();
  renderCanvas();
  closeBtn.focus();
}
