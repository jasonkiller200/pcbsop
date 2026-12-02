/** Web Speech API 語音聽寫（zh-TW）；不支援的瀏覽器回 supported:false。
 * Android Chrome 支援；iOS Safari 不支援 → 由呼叫端顯示回退提示。
 */
const SR = typeof window !== "undefined"
  && (window.SpeechRecognition || window.webkitSpeechRecognition);

export function createDictation({ onInterim, onFinal, onState, onUnsupported } = {}) {
  if (!SR) {
    if (onUnsupported) onUnsupported();
    return { supported: false, start() {}, stop() {} };
  }
  let rec = null;
  let active = false;
  let finalText = "";

  function create() {
    rec = new SR();
    rec.lang = "zh-TW";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          finalText += r[0].transcript;
          if (onFinal) onFinal(finalText);
        } else {
          interim += r[0].transcript;
        }
      }
      if (onInterim) onInterim(interim, finalText);
    };
    rec.onend = () => {
      // continuous 聽寫 ~60 秒會自動斷：仍在啟用狀態就重啟
      if (active) {
        try { rec.start(); } catch { /* 重複 start 忽略 */ }
      } else if (onState) {
        onState(false);
      }
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") {
        active = false;
        if (onState) onState(false);
        if (onInterim) onInterim("", "");
      }
    };
  }

  return {
    supported: true,
    start() {
      if (active) return;
      active = true;
      finalText = "";
      create();
      try { rec.start(); } catch { /* 已啟動 */ }
      if (onState) onState(true);
    },
    stop() {
      active = false;
      if (rec) {
        try { rec.stop(); } catch { /* 忽略 */ }
      }
      if (onState) onState(false);
    },
    getFinalText() {
      return finalText;
    },
  };
}