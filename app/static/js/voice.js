/** Web Speech API 語音聽寫（zh-TW）；不支援的瀏覽器回 supported:false。
 * Android Chrome 支援；iOS Safari 不支援 → 由呼叫端顯示回退提示。
 */
const SR = typeof window !== "undefined"
  && (window.SpeechRecognition || window.webkitSpeechRecognition);

export function createDictation({ onInterim, onFinal, onState, onUnsupported, onError, getLang } = {}) {
  if (!SR) {
    if (onUnsupported) onUnsupported();
    return { supported: false, start() {}, stop() {} };
  }
  let rec = null;
  let active = false;
  let finalText = "";

  function detach(instance) {
    if (!instance) return;
    instance.onresult = null;
    instance.onend = null;
    instance.onerror = null;
    try { instance.abort(); } catch { /* 忽略 */ }
  }

  function create() {
    const instance = new SR();
    rec = instance;
    const uiLang = typeof getLang === "function" ? getLang() : "zh";
    instance.lang = uiLang === "en" ? "en-US" : "zh-TW";
    instance.continuous = true;
    instance.interimResults = true;
    instance.onresult = (e) => {
      if (rec !== instance || !active) return;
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
    instance.onend = () => {
      if (rec !== instance) return;
      // continuous 聽寫 ~60 秒會自動斷：仍在啟用狀態就重啟
      if (active) {
        try { instance.start(); } catch { /* 重複 start 忽略 */ }
      } else if (onState) {
        onState(false);
      }
    };
    instance.onerror = (e) => {
      if (rec !== instance) return;
      const code = e && e.error ? e.error : "unknown";
      if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture" || code === "network") {
        active = false;
        if (onState) onState(false);
        if (onInterim) onInterim("", "");
      }
      if (code !== "no-speech" && code !== "aborted" && onError) {
        onError(code);
      }
    };
  }

  return {
    supported: true,
    start() {
      if (active) {
        detach(rec);
        rec = null;
      }
      active = true;
      finalText = "";
      create();
      try { rec.start(); } catch { /* 已啟動 */ }
      if (onState) onState(true);
    },
    stop() {
      active = false;
      const old = rec;
      rec = null;
      if (old) {
        old.onresult = null;
        old.onend = null;
        old.onerror = null;
        try { old.stop(); } catch { /* 忽略 */ }
      }
      if (onState) onState(false);
    },
    isActive() {
      return active;
    },
    getFinalText() {
      return finalText;
    },
  };
}