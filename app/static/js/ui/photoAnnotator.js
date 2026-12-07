/**
 * 原生 HTML5 Canvas 圖片標註與裁切編輯器（跨次圖層記憶版 — 零外部套件依賴、滑鼠與觸控通用）：
 * - 工具：選取/移動/縮放 (select)、箭頭 (arrow)、畫圈/橢圓 (circle)、畫框 (rect)、純文字 (text)、遞增序號章 (callout)、框選裁切 (crop)
 * - 物件編輯：單獨點選、拖曳移動、拉動端點/四角調整、即時改色與粗細、修改文字、單獨刪除（按鈕或 Delete/Backspace）
 * - 跨次圖層：存檔同時保存乾淨底圖與 shapes JSON，日後重新打開仍可單獨選取、修改或刪除舊標註
 */
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { promptModal } from "./modal.js";
import { t } from "./i18n.js";

const MAX_CANVAS_DIM = 2048;

const COLORS = [
  { id: "red", hex: "#ef4444", onFill: "#ffffff" },
  { id: "yellow", hex: "#facc15", onFill: "#0f172a" },
  { id: "green", hex: "#10b981", onFill: "#ffffff" },
  { id: "blue", hex: "#3b82f6", onFill: "#ffffff" },
  { id: "white", hex: "#ffffff", onFill: "#0f172a" },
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
  return (shapes || []).map((s) => ({ ...s }));
}

function normalizeLoadedShapes(rawShapes, savedW, savedH, actualW, actualH) {
  const sx = savedW && savedW > 0 ? actualW / savedW : 1;
  const sy = savedH && savedH > 0 ? actualH / savedH : 1;
  return cloneShapes(rawShapes).map((sh) => {
    if (sh.type === "arrow" || sh.type === "rect" || sh.type === "circle") {
      return {
        ...sh,
        x1: Number(sh.x1 || 0) * sx,
        y1: Number(sh.y1 || 0) * sy,
        x2: Number(sh.x2 || 0) * sx,
        y2: Number(sh.y2 || 0) * sy,
      };
    }
    return {
      ...sh,
      x: Number(sh.x || 0) * sx,
      y: Number(sh.y || 0) * sy,
    };
  });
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

function getTextMetricsBox(ctx, shape, scaleRef) {
  const sizeSpec = getSizeSpec(shape.size);
  const fontPx = Math.max(14, Math.round(sizeSpec.font * scaleRef));
  const lines = String(shape.text || "").split(/\r?\n/);
  ctx.save();
  ctx.font = `700 ${fontPx}px "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
  const lineH = Math.round(fontPx * 1.28);
  let maxW = 0;
  for (const ln of lines) {
    const m = ctx.measureText(ln).width;
    if (m > maxW) maxW = m;
  }
  ctx.restore();
  const totalH = Math.max(lineH, lines.length * lineH);
  const tx = Math.max(4, Math.min(ctx.canvas.width - maxW - 4, shape.x));
  const ty = Math.max(4, Math.min(ctx.canvas.height - totalH - 4, shape.y - totalH / 2));
  return { tx, ty, w: Math.max(16, maxW), h: totalH, fontPx, lineH, lines };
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
    const box = getTextMetricsBox(ctx, shape, scaleRef);
    ctx.font = `700 ${box.fontPx}px "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 4 * scaleRef;
    ctx.fillStyle = shape.color;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    box.lines.forEach((ln, idx) => {
      ctx.fillText(ln, box.tx, box.ty + idx * box.lineH);
    });
  }

  ctx.restore();
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let tVal = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  tVal = Math.max(0, Math.min(1, tVal));
  return Math.hypot(px - (x1 + tVal * dx), py - (y1 + tVal * dy));
}

function getShapeHandles(shape) {
  if (shape.type === "arrow") {
    return [
      { id: "p1", x: shape.x1, y: shape.y1 },
      { id: "p2", x: shape.x2, y: shape.y2 },
    ];
  }
  if (shape.type === "rect" || shape.type === "circle") {
    return [
      { id: "p1", x: shape.x1, y: shape.y1 },
      { id: "p2", x: shape.x2, y: shape.y2 },
      { id: "p1x_p2y", x: shape.x1, y: shape.y2 },
      { id: "p2x_p1y", x: shape.x2, y: shape.y1 },
    ];
  }
  return [];
}

function hitTestHandle(shape, pt, hitTol) {
  const handles = getShapeHandles(shape);
  for (const h of handles) {
    if (Math.hypot(pt.x - h.x, pt.y - h.y) <= hitTol * 1.05) {
      return h.id;
    }
  }
  return null;
}

function hitTestSingleShape(ctx, shape, pt, scaleRef, hitTol) {
  const sizeSpec = getSizeSpec(shape.size);
  const strokeHalf = (sizeSpec.stroke * scaleRef) / 2;
  const tol = hitTol + strokeHalf;

  if (shape.type === "callout") {
    const r = Math.max(13, sizeSpec.calloutR * scaleRef);
    return Math.hypot(pt.x - shape.x, pt.y - shape.y) <= r + hitTol * 0.5;
  }
  if (shape.type === "text") {
    const b = getTextMetricsBox(ctx, shape, scaleRef);
    const pad = hitTol * 0.45;
    return (
      pt.x >= b.tx - pad &&
      pt.x <= b.tx + b.w + pad &&
      pt.y >= b.ty - pad &&
      pt.y <= b.ty + b.h + pad
    );
  }
  if (shape.type === "arrow") {
    return distToSegment(pt.x, pt.y, shape.x1, shape.y1, shape.x2, shape.y2) <= tol;
  }
  if (shape.type === "rect") {
    const x1 = Math.min(shape.x1, shape.x2);
    const y1 = Math.min(shape.y1, shape.y2);
    const x2 = Math.max(shape.x1, shape.x2);
    const y2 = Math.max(shape.y1, shape.y2);
    if (pt.x < x1 - tol || pt.x > x2 + tol || pt.y < y1 - tol || pt.y > y2 + tol) {
      return false;
    }
    const nearEdge =
      Math.abs(pt.x - x1) <= tol ||
      Math.abs(pt.x - x2) <= tol ||
      Math.abs(pt.y - y1) <= tol ||
      Math.abs(pt.y - y2) <= tol;
    const isSmall = x2 - x1 < tol * 2.2 || y2 - y1 < tol * 2.2;
    return nearEdge || isSmall;
  }
  if (shape.type === "circle") {
    const cx = (shape.x1 + shape.x2) / 2;
    const cy = (shape.y1 + shape.y2) / 2;
    const rx = Math.max(2, Math.abs(shape.x2 - shape.x1) / 2);
    const ry = Math.max(2, Math.abs(shape.y2 - shape.y1) / 2);
    const norm = Math.hypot((pt.x - cx) / rx, (pt.y - cy) / ry);
    const approxDist = Math.abs(norm - 1) * Math.min(rx, ry);
    const isSmall = rx < tol * 1.2 || ry < tol * 1.2;
    return approxDist <= tol || (isSmall && norm <= 1.2);
  }
  return false;
}

function drawSelectionOverlay(ctx, shape, scaleRef) {
  if (!shape) return;
  const pad = Math.max(6, 8 * scaleRef);
  const handleR = Math.max(5, 6.5 * scaleRef);
  ctx.save();
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = Math.max(1.5, 2 * scaleRef);
  ctx.setLineDash([6 * scaleRef, 4 * scaleRef]);

  if (shape.type === "arrow") {
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.stroke();
  } else if (shape.type === "rect" || shape.type === "circle") {
    const x = Math.min(shape.x1, shape.x2) - pad * 0.5;
    const y = Math.min(shape.y1, shape.y2) - pad * 0.5;
    const w = Math.abs(shape.x2 - shape.x1) + pad;
    const h = Math.abs(shape.y2 - shape.y1) + pad;
    ctx.strokeRect(x, y, w, h);
  } else if (shape.type === "callout") {
    const r = Math.max(13, getSizeSpec(shape.size).calloutR * scaleRef) + pad * 0.7;
    ctx.strokeRect(shape.x - r, shape.y - r, r * 2, r * 2);
  } else if (shape.type === "text") {
    const b = getTextMetricsBox(ctx, shape, scaleRef);
    ctx.strokeRect(b.tx - pad, b.ty - pad * 0.7, b.w + pad * 2, b.h + pad * 1.4);
  }

  ctx.setLineDash([]);
  const handles = getShapeHandles(shape);
  for (const h of handles) {
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#0284c7";
    ctx.lineWidth = Math.max(2, 2.2 * scaleRef);
    ctx.beginPath();
    ctx.arc(h.x, h.y, handleR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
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

export async function openPhotoAnnotator({ src, initialAnnotation = null, onSave, showToast }) {
  const baseSrc = (initialAnnotation && initialAnnotation.base_url) || src;
  let img;
  try {
    img = await loadImage(baseSrc);
  } catch (err) {
    if (showToast) showToast(err.message, true);
    return;
  }

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const initBaseCanvas = createInitialBaseCanvas(img);
  const initShapes = initialAnnotation && Array.isArray(initialAnnotation.shapes)
    ? normalizeLoadedShapes(
        initialAnnotation.shapes,
        initialAnnotation.canvas_w,
        initialAnnotation.canvas_h,
        initBaseCanvas.width,
        initBaseCanvas.height
      )
    : [];
  const initNextCallout =
    initialAnnotation && Number(initialAnnotation.next_callout) > 0
      ? Number(initialAnnotation.next_callout)
      : 1;

  let history = [
    {
      baseCanvas: initBaseCanvas,
      baseModified: false,
      shapes: initShapes,
      nextCallout: initNextCallout,
    },
  ];
  let histIdx = 0;

  // 若重開已有標註的圖片，預設切到「選取」工具方便立即點選刪改；新圖預設「箭頭」
  let currentTool = initShapes.length > 0 ? "select" : "arrow";
  let currentColor = COLORS[0].hex;
  let currentSize = "md";
  let selectedIdx = null;
  let dragState = null;
  let draftShape = null;
  let cropRect = null;
  let activePointerId = null;
  let lastTapInfo = { time: 0, idx: -1 };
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
    { id: "select", iconName: "pointer", labelKey: "annToolSelect" },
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
        <div class="ann-head-top">
          <h3 id="ann-dialog-title" class="ann-title">${icon("edit", 17)}<span class="ann-title-text">${escapeHtml(t("annModalTitle"))}</span></h3>
          <button type="button" id="ann-close-btn" class="ann-close-btn" aria-label="${escapeHtml(t("closeBtnLabel"))}" title="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
        </div>
        <div class="ann-head-actions">
          <button type="button" id="ann-edit-text-btn" class="ann-act-btn hidden" title="${escapeHtml(t("annEditTextBtn"))}" aria-label="${escapeHtml(t("annEditTextBtn"))}">${icon("type", 16)}<span class="ann-act-label">${escapeHtml(t("annEditTextBtn"))}</span></button>
          <button type="button" id="ann-del-sel-btn" class="ann-act-btn ann-del-sel-btn" title="${escapeHtml(t("annDeleteSelected"))}" aria-label="${escapeHtml(t("annDeleteSelected"))}" disabled>${icon("trash", 16)}<span class="ann-act-label ann-lbl-full">${escapeHtml(t("annDeleteSelected"))}</span><span class="ann-act-label ann-lbl-short">${escapeHtml(t("annDeleteSelectedShort"))}</span></button>
          <button type="button" id="ann-rotate-btn" class="ann-act-btn" title="${escapeHtml(t("annRotate90"))}" aria-label="${escapeHtml(t("annRotate90"))}">${icon("rotateCw", 16)}<span class="ann-act-label ann-lbl-full">${escapeHtml(t("annRotate90"))}</span><span class="ann-act-label ann-lbl-short">${escapeHtml(t("annRotateShort"))}</span></button>
          <button type="button" id="ann-undo-btn" class="ann-act-btn" title="${escapeHtml(t("annUndo"))}" aria-label="${escapeHtml(t("annUndo"))}" disabled>${icon("undo", 16)}<span class="ann-act-label">${escapeHtml(t("annUndo"))}</span></button>
          <button type="button" id="ann-redo-btn" class="ann-act-btn" title="${escapeHtml(t("annRedo"))}" aria-label="${escapeHtml(t("annRedo"))}" disabled>${icon("redo", 16)}<span class="ann-act-label">${escapeHtml(t("annRedo"))}</span></button>
          <button type="button" id="ann-clear-btn" class="ann-act-btn" title="${escapeHtml(t("annClear"))}" aria-label="${escapeHtml(t("annClear"))}" disabled>${icon("eraser", 16)}<span class="ann-act-label ann-lbl-full">${escapeHtml(t("annClear"))}</span><span class="ann-act-label ann-lbl-short">${escapeHtml(t("annClearShort"))}</span></button>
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
  document.body.classList.add("ann-open");

  const dialog = backdrop.querySelector(".ann-dialog");
  const stage = backdrop.querySelector(".ann-stage");
  const canvas = backdrop.querySelector("#ann-canvas");
  const ctx = canvas.getContext("2d");

  /** 依目前可視視窗同步手機端滿版位置，避免網址列／鍵盤造成模態偏移。 */
  function syncViewportBox() {
    const vv = window.visualViewport;
    if (vv) {
      backdrop.style.setProperty("--ann-vvh", `${Math.round(vv.height)}px`);
      backdrop.style.setProperty("--ann-vvt", `${Math.round(vv.offsetTop)}px`);
      backdrop.style.setProperty("--ann-vvw", `${Math.round(vv.width)}px`);
      backdrop.style.setProperty("--ann-vvl", `${Math.round(vv.offsetLeft)}px`);
    }
  }

  /** 精準依畫布區可用寬高置中縮放 canvas，避免手機端 flex 溢出或偏移。 */
  function fitCanvasToStage() {
    if (!stage || !canvas.width || !canvas.height) return;
    const cs = getComputedStyle(stage);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const availW = Math.max(40, stage.clientWidth - padX);
    const availH = Math.max(40, stage.clientHeight - padY);
    const scale = Math.min(availW / canvas.width, availH / canvas.height);
    canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`;
    canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`;
  }

  const onViewportChange = () => {
    syncViewportBox();
    fitCanvasToStage();
  };
  syncViewportBox();
  window.addEventListener("resize", onViewportChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", onViewportChange);
    window.visualViewport.addEventListener("scroll", onViewportChange);
  }
  const stageObserver =
    typeof ResizeObserver === "function" ? new ResizeObserver(() => fitCanvasToStage()) : null;
  if (stageObserver && stage) stageObserver.observe(stage);
  const editTextBtn = backdrop.querySelector("#ann-edit-text-btn");
  const delSelBtn = backdrop.querySelector("#ann-del-sel-btn");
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

  function getHitTol() {
    const rect = canvas.getBoundingClientRect();
    const cssScale = canvas.width / Math.max(1, rect.width || canvas.width);
    return Math.max(12 * getScaleRef(), 16 * cssScale);
  }

  function getActiveShapes() {
    return dragState ? dragState.workingShapes : curState().shapes;
  }

  function renderCanvas({ includeCropOverlay = true, includeSelectionOverlay = true } = {}) {
    const st = curState();
    const dimChanged = canvas.width !== st.baseCanvas.width || canvas.height !== st.baseCanvas.height;
    if (dimChanged) {
      canvas.width = st.baseCanvas.width;
      canvas.height = st.baseCanvas.height;
    }
    const scaleRef = getScaleRef();
    const shapesToDraw = getActiveShapes();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(st.baseCanvas, 0, 0);
    for (const sh of shapesToDraw) {
      drawShape(ctx, sh, scaleRef);
    }
    if (draftShape) {
      drawShape(ctx, draftShape, scaleRef);
    }
    if (
      includeSelectionOverlay &&
      currentTool === "select" &&
      selectedIdx !== null &&
      shapesToDraw[selectedIdx]
    ) {
      drawSelectionOverlay(ctx, shapesToDraw[selectedIdx], scaleRef);
    }
    if (includeCropOverlay && currentTool === "crop" && cropRect) {
      drawCropOverlay(ctx, cropRect, scaleRef);
    }
    if (dimChanged) {
      fitCanvasToStage();
    }
  }

  function syncToolbarState() {
    const st = curState();
    if (selectedIdx !== null && !st.shapes[selectedIdx]) {
      selectedIdx = null;
    }
    const selShape = selectedIdx !== null ? st.shapes[selectedIdx] : null;

    canvas.style.cursor = currentTool === "select" ? (selShape ? "move" : "default") : "crosshair";
    delSelBtn.disabled = saving || !selShape;
    editTextBtn.classList.toggle("hidden", !selShape || selShape.type !== "text");
    editTextBtn.disabled = saving;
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

  function deleteSelectedShape() {
    const st = curState();
    if (saving || selectedIdx === null || !st.shapes[selectedIdx]) return;
    const nextShapes = cloneShapes(st.shapes);
    nextShapes.splice(selectedIdx, 1);
    selectedIdx = null;
    pushState({
      baseCanvas: st.baseCanvas,
      baseModified: st.baseModified,
      shapes: nextShapes,
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  }

  async function editSelectedText() {
    const st = curState();
    if (saving || selectedIdx === null || !st.shapes[selectedIdx]) return;
    const target = st.shapes[selectedIdx];
    if (target.type !== "text") return;
    const textVal = await promptModal({
      title: t("annEditTextPromptTitle"),
      message: t("annTextPromptMsg"),
      placeholder: t("annTextPlaceholder"),
      defaultValue: target.text || "",
      confirmText: t("saveStepBtn"),
      cancelText: t("cancel"),
    });
    if (textVal === null) return;
    const trimmed = textVal.trim();
    if (!trimmed) {
      deleteSelectedShape();
      return;
    }
    if (trimmed === target.text) return;
    const nextShapes = cloneShapes(st.shapes);
    nextShapes[selectedIdx] = { ...nextShapes[selectedIdx], text: trimmed };
    pushState({
      baseCanvas: st.baseCanvas,
      baseModified: st.baseModified,
      shapes: nextShapes,
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  }

  delSelBtn.addEventListener("click", deleteSelectedShape);
  editTextBtn.addEventListener("click", editSelectedText);

  // 工具、顏色、粗細切換（若目前有選中物件，點顏色或粗細會同步修改該選中物件！）
  backdrop.querySelectorAll(".ann-tool-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentTool = btn.dataset.tool;
      if (currentTool !== "select") selectedIdx = null;
      cropRect = null;
      draftShape = null;
      syncToolbarState();
      renderCanvas();
    });
  });

  backdrop.querySelectorAll(".ann-color-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentColor = btn.dataset.color;
      const st = curState();
      if (currentTool === "select" && selectedIdx !== null && st.shapes[selectedIdx]) {
        if (st.shapes[selectedIdx].color !== currentColor) {
          const nextShapes = cloneShapes(st.shapes);
          nextShapes[selectedIdx] = { ...nextShapes[selectedIdx], color: currentColor };
          pushState({
            baseCanvas: st.baseCanvas,
            baseModified: st.baseModified,
            shapes: nextShapes,
            nextCallout: st.nextCallout,
          });
        }
      }
      syncToolbarState();
      renderCanvas();
    });
  });

  backdrop.querySelectorAll(".ann-size-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSize = btn.dataset.size;
      const st = curState();
      if (currentTool === "select" && selectedIdx !== null && st.shapes[selectedIdx]) {
        if (st.shapes[selectedIdx].size !== currentSize) {
          const nextShapes = cloneShapes(st.shapes);
          nextShapes[selectedIdx] = { ...nextShapes[selectedIdx], size: currentSize };
          pushState({
            baseCanvas: st.baseCanvas,
            baseModified: st.baseModified,
            shapes: nextShapes,
            nextCallout: st.nextCallout,
          });
        }
      }
      syncToolbarState();
      renderCanvas();
    });
  });

  // 復原 / 重做 / 清除 / 旋轉 90°
  function doUndo() {
    if (histIdx <= 0 || saving) return;
    histIdx--;
    cropRect = null;
    selectedIdx = null;
    syncToolbarState();
    renderCanvas();
  }

  function doRedo() {
    if (histIdx >= history.length - 1 || saving) return;
    histIdx++;
    cropRect = null;
    selectedIdx = null;
    syncToolbarState();
    renderCanvas();
  }

  undoBtn.addEventListener("click", doUndo);
  redoBtn.addEventListener("click", doRedo);

  clearBtn.addEventListener("click", () => {
    const st = curState();
    if (!st.shapes.length || saving) return;
    selectedIdx = null;
    pushState({
      baseCanvas: st.baseCanvas,
      baseModified: st.baseModified,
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
      baseModified: true,
      shapes: rotatedShapes,
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  });

  // 裁切套用（只裁切乾淨底圖並平移保留向量標註物件，讓存檔後依然可選取刪改！）
  cropApplyBtn.addEventListener("click", () => {
    if (!cropRect || saving) return;
    const x = Math.round(Math.min(cropRect.x1, cropRect.x2));
    const y = Math.round(Math.min(cropRect.y1, cropRect.y2));
    const w = Math.round(Math.abs(cropRect.x2 - cropRect.x1));
    const h = Math.round(Math.abs(cropRect.y2 - cropRect.y1));
    if (w < 24 || h < 24) return;

    const st = curState();
    const cropped = document.createElement("canvas");
    cropped.width = w;
    cropped.height = h;
    cropped.getContext("2d").drawImage(st.baseCanvas, x, y, w, h, 0, 0, w, h);

    const shiftedShapes = st.shapes
      .map((sh) => {
        if (sh.type === "arrow" || sh.type === "rect" || sh.type === "circle") {
          return {
            ...sh,
            x1: sh.x1 - x,
            y1: sh.y1 - y,
            x2: sh.x2 - x,
            y2: sh.y2 - y,
          };
        }
        return {
          ...sh,
          x: sh.x - x,
          y: sh.y - y,
        };
      })
      .filter((sh) => {
        if (sh.type === "arrow" || sh.type === "rect" || sh.type === "circle") {
          const minX = Math.min(sh.x1, sh.x2);
          const maxX = Math.max(sh.x1, sh.x2);
          const minY = Math.min(sh.y1, sh.y2);
          const maxY = Math.max(sh.y1, sh.y2);
          return maxX >= 0 && minX <= w && maxY >= 0 && minY <= h;
        }
        return sh.x >= -20 && sh.x <= w + 20 && sh.y >= -20 && sh.y <= h + 20;
      });

    cropRect = null;
    selectedIdx = null;
    currentTool = shiftedShapes.length ? "select" : "arrow";
    pushState({
      baseCanvas: cropped,
      baseModified: true,
      shapes: shiftedShapes,
      nextCallout: st.nextCallout,
    });
    syncToolbarState();
    renderCanvas();
  });

  cropCancelBtn.addEventListener("click", () => {
    cropRect = null;
    currentTool = curState().shapes.length ? "select" : "arrow";
    syncToolbarState();
    renderCanvas();
  });

  // Canvas Pointer Events（選取拖曳 + 繪製標註）
  canvas.addEventListener("pointerdown", async (e) => {
    if (saving) return;
    if (e.button !== undefined && e.button !== 0) return;
    const pt = toCanvasPoint(e);

    if (currentTool === "select") {
      e.preventDefault();
      const st = curState();
      const scaleRef = getScaleRef();
      const hitTol = getHitTol();

      // 1. 先檢查已選取物件的控制點（端點或四角）
      if (selectedIdx !== null && st.shapes[selectedIdx]) {
        const handleId = hitTestHandle(st.shapes[selectedIdx], pt, hitTol);
        if (handleId) {
          activePointerId = e.pointerId;
          try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          dragState = {
            mode: "handle",
            handleId,
            idx: selectedIdx,
            startPt: pt,
            origShape: { ...st.shapes[selectedIdx] },
            workingShapes: cloneShapes(st.shapes),
            moved: false,
          };
          return;
        }
      }

      // 2. 由最上層往下做物件點擊偵測
      let hitIdx = null;
      for (let i = st.shapes.length - 1; i >= 0; i--) {
        if (hitTestSingleShape(ctx, st.shapes[i], pt, scaleRef, hitTol)) {
          hitIdx = i;
          break;
        }
      }

      if (hitIdx !== null) {
        const now = Date.now();
        const isDoubleTap = hitIdx === lastTapInfo.idx && now - lastTapInfo.time < 330;
        lastTapInfo = { time: now, idx: hitIdx };

        selectedIdx = hitIdx;
        const picked = st.shapes[hitIdx];
        if (picked.color) currentColor = picked.color;
        if (picked.size) currentSize = picked.size;
        syncToolbarState();
        renderCanvas();

        if (isDoubleTap && picked.type === "text") {
          await editSelectedText();
          return;
        }

        activePointerId = e.pointerId;
        try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        dragState = {
          mode: "move",
          idx: hitIdx,
          startPt: pt,
          origShape: { ...picked },
          workingShapes: cloneShapes(st.shapes),
          moved: false,
        };
      } else {
        selectedIdx = null;
        syncToolbarState();
        renderCanvas();
      }
      return;
    }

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
        baseModified: st.baseModified,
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
        baseModified: st.baseModified,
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

    if (currentTool === "select" && dragState) {
      const dx = pt.x - dragState.startPt.x;
      const dy = pt.y - dragState.startPt.y;
      if (Math.hypot(dx, dy) >= 2) dragState.moved = true;

      const orig = dragState.origShape;
      const target = { ...orig };

      if (dragState.mode === "move") {
        if (orig.type === "arrow" || orig.type === "rect" || orig.type === "circle") {
          target.x1 = orig.x1 + dx;
          target.y1 = orig.y1 + dy;
          target.x2 = orig.x2 + dx;
          target.y2 = orig.y2 + dy;
        } else {
          target.x = Math.max(0, Math.min(canvas.width, orig.x + dx));
          target.y = Math.max(0, Math.min(canvas.height, orig.y + dy));
        }
      } else if (dragState.mode === "handle") {
        if (dragState.handleId === "p1") {
          target.x1 = pt.x;
          target.y1 = pt.y;
        } else if (dragState.handleId === "p2") {
          target.x2 = pt.x;
          target.y2 = pt.y;
        } else if (dragState.handleId === "p1x_p2y") {
          target.x1 = pt.x;
          target.y2 = pt.y;
        } else if (dragState.handleId === "p2x_p1y") {
          target.x2 = pt.x;
          target.y1 = pt.y;
        }
      }

      dragState.workingShapes[dragState.idx] = target;
      renderCanvas();
      return;
    }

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

    if (currentTool === "select" && dragState) {
      const finished = dragState;
      dragState = null;
      if (finished.moved) {
        const st = curState();
        pushState({
          baseCanvas: st.baseCanvas,
          baseModified: st.baseModified,
          shapes: finished.workingShapes,
          nextCallout: st.nextCallout,
        });
      }
      syncToolbarState();
      renderCanvas();
      return;
    }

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
          baseModified: st.baseModified,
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

  // 關閉與鍵盤快捷鍵 / Delete 單獨刪除 / Focus Trap
  function closeEditor() {
    if (saving) return;
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onViewportChange);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", onViewportChange);
      window.visualViewport.removeEventListener("scroll", onViewportChange);
    }
    if (stageObserver) stageObserver.disconnect();
    document.body.classList.remove("ann-open");
    backdrop.remove();
    if (prevFocus && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  }

  function onKeyDown(e) {
    if (document.querySelector(".modal-backdrop")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (selectedIdx !== null) {
        selectedIdx = null;
        syncToolbarState();
        renderCanvas();
        return;
      }
      closeEditor();
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && selectedIdx !== null) {
      e.preventDefault();
      deleteSelectedShape();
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
      ).filter((el) => !el.closest(".hidden") && !el.classList.contains("hidden"));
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

  function canvasToJpegBlob(targetCanvas) {
    return new Promise((resolve, reject) => {
      targetCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("匯出圖片失敗"))),
        "image/jpeg",
        0.92
      );
    });
  }

  async function handleExport(mode) {
    if (saving) return;
    saving = true;
    cropRect = null;
    draftShape = null;
    // 匯出時隱藏選取框與裁切遮罩，僅輸出乾淨合成圖
    renderCanvas({ includeCropOverlay: false, includeSelectionOverlay: false });
    saveReplaceLabel.textContent = t("annSavingBtn");
    syncToolbarState();

    try {
      const st = curState();
      const compositeBlob = await canvasToJpegBlob(canvas);
      let baseBlob = null;
      if (st.baseModified && st.shapes.length > 0) {
        baseBlob = await canvasToJpegBlob(st.baseCanvas);
      }
      const annotation = {
        shapes: st.shapes,
        next_callout: st.nextCallout,
        canvas_w: st.baseCanvas.width,
        canvas_h: st.baseCanvas.height,
      };
      await onSave({ compositeBlob, baseBlob, annotation, mode });
      saving = false;
      closeEditor();
    } catch (err) {
      saving = false;
      saveReplaceLabel.textContent = t("annSaveReplaceBtn");
      syncToolbarState();
      renderCanvas();
      if (showToast) showToast(t("photoAnnotateFailedToast", { msg: err.message }), true);
    }
  }

  saveReplaceBtn.addEventListener("click", () => handleExport("replace"));
  saveCopyBtn.addEventListener("click", () => handleExport("copy"));

  syncToolbarState();
  renderCanvas();
  fitCanvasToStage();
  closeBtn.focus();
}
