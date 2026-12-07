/**
 * Free Text-to-Speech supporting:
 * 1. Browser Web Speech API (window.speechSynthesis) — zero backend, zero cost.
 * 2. Optional Neural TTS endpoint (config.ttsEndpoint, e.g. /api/tts using Edge Neural voices)
 *    for studio-quality Sinhala (si-LK-ThiliniNeural / si-LK-SameeraNeural) and any language
 *    across Chrome, Safari, Firefox, and mobile.
 */

const SCRIPT_LANGS = [
  [/[\u0D80-\u0DFF]/, "si-LK"], // Sinhala
  [/[\u0B80-\u0BFF]/, "ta-LK"], // Tamil
  [/[\u0900-\u097F]/, "hi-IN"], // Hindi / Devanagari
  [/[\u0980-\u09FF]/, "bn-IN"], // Bengali
  [/[\u0600-\u06FF]/, "ar-SA"], // Arabic
  [/[\u0E00-\u0E7F]/, "th-TH"], // Thai
  [/[\u3040-\u30FF]/, "ja-JP"], // Japanese
  [/[\uAC00-\uD7AF]/, "ko-KR"], // Korean
  [/[\u4E00-\u9FFF]/, "zh-CN"], // Chinese
  [/[\u0400-\u04FF]/, "ru-RU"]  // Russian / Cyrillic
];

const LANG_NAMES = {
  si: "Sinhala",
  ta: "Tamil",
  en: "English",
  hi: "Hindi",
  bn: "Bengali",
  ar: "Arabic",
  th: "Thai",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  ru: "Russian",
  fr: "French",
  de: "German",
  es: "Spanish",
  pt: "Portuguese",
  it: "Italian",
  ur: "Urdu",
  ms: "Malay",
  id: "Indonesian",
  tr: "Turkish"
};

export const NEURAL_VOICES = [
  { id: "si-LK-ThiliniNeural", name: "Thilini (Sinhala Neural)", lang: "si-LK" },
  { id: "si-LK-SameeraNeural", name: "Sameera (Sinhala Neural)", lang: "si-LK" },
  { id: "ta-LK-SaranyaNeural", name: "Saranya (Tamil Neural)", lang: "ta-LK" },
  { id: "ta-LK-KumarNeural", name: "Kumar (Tamil Neural)", lang: "ta-LK" },
  { id: "en-US-JennyNeural", name: "Jenny (English Neural)", lang: "en-US" },
  { id: "en-US-GuyNeural", name: "Guy (English Neural)", lang: "en-US" },
  { id: "hi-IN-SwaraNeural", name: "Swara (Hindi Neural)", lang: "hi-IN" },
  { id: "ar-SA-ZariyahNeural", name: "Zariyah (Arabic Neural)", lang: "ar-SA" },
  { id: "fr-FR-DeniseNeural", name: "Denise (French Neural)", lang: "fr-FR" },
  { id: "de-DE-KatjaNeural", name: "Katja (German Neural)", lang: "de-DE" },
  { id: "es-ES-ElviraNeural", name: "Elvira (Spanish Neural)", lang: "es-ES" },
  { id: "zh-CN-XiaoxiaoNeural", name: "Xiaoxiao (Chinese Neural)", lang: "zh-CN" },
  { id: "ja-JP-NanamiNeural", name: "Nanami (Japanese Neural)", lang: "ja-JP" },
  { id: "ko-KR-SunHiNeural", name: "SunHi (Korean Neural)", lang: "ko-KR" }
];

export function isTtsSupported() {
  return (
    typeof window !== "undefined" &&
    (("speechSynthesis" in window && typeof window.SpeechSynthesisUtterance !== "undefined") ||
      typeof window.Audio !== "undefined")
  );
}

export function detectTextLang(text, attrLang) {
  const sample = String(text || "").slice(0, 600);
  for (const [re, code] of SCRIPT_LANGS) {
    if (re.test(sample)) return code;
  }
  const clean = String(attrLang || "").trim();
  if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(clean)) return clean;
  return (typeof navigator !== "undefined" && navigator.language) || "en-US";
}

export function baseLang(code) {
  return String(code || "").toLowerCase().split("-")[0];
}

export function langLabel(code) {
  const b = baseLang(code);
  return LANG_NAMES[b] || code || "Default";
}

/**
 * Splits page text into natural sentence chunks so both browser speechSynthesis
 * and neural TTS endpoint stream smoothly with low latency.
 */
export function splitIntoChunks(text, maxLen = 220) {
  const clean = String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!clean) return [];

  const rawParts = clean
    .split(/(?<=[.!?।。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  for (const part of rawParts) {
    if (part.length <= maxLen) {
      chunks.push(part);
      continue;
    }
    const words = part.split(/\s+/);
    let cur = "";
    for (const w of words) {
      if (cur && cur.length + 1 + w.length > maxLen) {
        chunks.push(cur);
        cur = w;
      } else {
        cur = cur ? cur + " " + w : w;
      }
    }
    if (cur) chunks.push(cur);
  }
  return chunks;
}

export function pickBestVoice(voices, targetLang, preferredVoiceURI = "") {
  if (!Array.isArray(voices) || !voices.length) return null;
  if (preferredVoiceURI && !preferredVoiceURI.startsWith("neural:")) {
    const exactPref = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (exactPref) return exactPref;
  }
  const norm = String(targetLang || "").toLowerCase();
  const base = baseLang(norm);
  if (!base) return voices[0] || null;

  const exact = voices.filter((v) => String(v.lang || "").toLowerCase() === norm);
  if (exact.length) {
    return exact.find((v) => /natural|online|google/i.test(v.name)) || exact[0];
  }
  const prefix = voices.filter((v) => baseLang(v.lang) === base);
  if (prefix.length) {
    return prefix.find((v) => /natural|online|google/i.test(v.name)) || prefix[0];
  }
  return null;
}

export function pickNeuralVoice(targetLang, preferredVoiceURI = "") {
  if (preferredVoiceURI && preferredVoiceURI.startsWith("neural:")) {
    return preferredVoiceURI.slice(7);
  }
  const base = baseLang(targetLang);
  const match = NEURAL_VOICES.find((v) => baseLang(v.lang) === base);
  return match ? match.id : "";
}

export function createTtsController({ onStateChange, getEndpoint } = {}) {
  const synth =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
      ? window.speechSynthesis
      : null;

  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

  let speedIdx = 1;
  let state = "idle"; // "idle" | "playing" | "paused"
  let statusText = "";
  let currentLang = "";
  let selectedVoiceURI = "";
  let mode = "browser"; // "browser" | "endpoint"
  let chunks = [];
  let chunkIdx = 0;
  let runId = 0;

  let activeAudio = null;
  let activeBlobUrl = "";
  let fetchAc = null;
  let prefetchCache = new Map(); // idx -> Promise<string blobUrl>

  const endpointUrl = () => {
    try {
      return typeof getEndpoint === "function" ? String(getEndpoint() || "").trim() : "";
    } catch {
      return "";
    }
  };

  const notify = () => {
    if (typeof onStateChange === "function") {
      onStateChange({
        state,
        statusText,
        lang: currentLang,
        rate: SPEEDS[speedIdx],
        voiceURI: selectedVoiceURI
      });
    }
  };

  const getVoices = () => {
    if (!synth) return [];
    try {
      return synth.getVoices() || [];
    } catch {
      return [];
    }
  };

  const cleanupAudio = () => {
    if (fetchAc) {
      try {
        fetchAc.abort();
      } catch {}
      fetchAc = null;
    }
    if (activeAudio) {
      try {
        activeAudio.pause();
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.src = "";
      } catch {}
      activeAudio = null;
    }
    if (activeBlobUrl) {
      try {
        URL.revokeObjectURL(activeBlobUrl);
      } catch {}
      activeBlobUrl = "";
    }
    for (const p of prefetchCache.values()) {
      p.then((u) => {
        if (u) {
          try {
            URL.revokeObjectURL(u);
          } catch {}
        }
      }).catch(() => {});
    }
    prefetchCache.clear();
  };

  const stop = (silent = false) => {
    runId++;
    chunks = [];
    chunkIdx = 0;
    cleanupAudio();
    if (synth) {
      try {
        synth.cancel();
      } catch {}
    }
    state = "idle";
    if (!silent) {
      statusText = "";
      notify();
    }
  };

  const fetchChunkAudio = (idx, id, ep, voiceId, signal) => {
    if (prefetchCache.has(idx)) return prefetchCache.get(idx);
    const p = fetch(ep, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: chunks[idx],
        lang: currentLang,
        voice: voiceId,
        rate: 1
      }),
      signal
    }).then(async (res) => {
      if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
      const blob = await res.blob();
      if (id !== runId) return "";
      return URL.createObjectURL(blob);
    });
    prefetchCache.set(idx, p);
    return p;
  };

  const playNextEndpoint = async (id, ep, voiceId) => {
    if (id !== runId) return;
    if (chunkIdx >= chunks.length) {
      cleanupAudio();
      state = "idle";
      statusText = "";
      notify();
      return;
    }

    if (!fetchAc) fetchAc = new AbortController();
    const signal = fetchAc.signal;
    const cur = chunkIdx;

    // Prefetch next chunk in parallel for gapless reading
    if (cur + 1 < chunks.length) {
      fetchChunkAudio(cur + 1, id, ep, voiceId, signal).catch(() => {});
    }

    try {
      statusText = cur === 0 ? `Loading ${langLabel(currentLang)}…` : `Reading (${langLabel(currentLang)})`;
      notify();
      const blobUrl = await fetchChunkAudio(cur, id, ep, voiceId, signal);
      prefetchCache.delete(cur);
      if (id !== runId || !blobUrl) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return;
      }

      if (activeBlobUrl) {
        try {
          URL.revokeObjectURL(activeBlobUrl);
        } catch {}
      }
      activeBlobUrl = blobUrl;

      const audio = new window.Audio(blobUrl);
      audio.playbackRate = SPEEDS[speedIdx];
      activeAudio = audio;

      audio.onended = () => {
        if (id !== runId) return;
        chunkIdx++;
        playNextEndpoint(id, ep, voiceId);
      };
      audio.onerror = () => {
        if (id !== runId) return;
        state = "idle";
        statusText = "Audio playback failed";
        notify();
      };

      statusText = `Reading (${langLabel(currentLang)})`;
      notify();
      await audio.play();
    } catch (err) {
      if (id !== runId) return;
      if (err && err.name === "AbortError") return;
      state = "idle";
      statusText = "TTS server unavailable";
      notify();
    }
  };

  const speakNextBrowser = (id) => {
    if (!synth || id !== runId) return;
    if (chunkIdx >= chunks.length) {
      state = "idle";
      statusText = "";
      notify();
      return;
    }

    const u = new window.SpeechSynthesisUtterance(chunks[chunkIdx]);
    u.lang = currentLang;
    u.rate = SPEEDS[speedIdx];

    const voices = getVoices();
    const voice = pickBestVoice(voices, currentLang, selectedVoiceURI);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang || currentLang;
    }

    u.onend = () => {
      if (id !== runId) return;
      chunkIdx++;
      speakNextBrowser(id);
    };
    u.onerror = (ev) => {
      if (id !== runId) return;
      if (ev && (ev.error === "canceled" || ev.error === "interrupted")) return;
      state = "idle";
      statusText = "Speech stopped";
      notify();
    };

    try {
      synth.speak(u);
    } catch {
      state = "idle";
      statusText = "Unable to start speech";
      notify();
    }
  };

  const speak = (text, attrLang) => {
    stop(true);
    const list = splitIntoChunks(text);
    if (!list.length) {
      state = "idle";
      statusText = "No text on this page";
      notify();
      return;
    }

    currentLang = detectTextLang(text, attrLang);
    chunks = list;
    chunkIdx = 0;
    const id = ++runId;

    const ep = endpointUrl();
    const voices = getVoices();
    const browserMatch = pickBestVoice(voices, currentLang, selectedVoiceURI);
    const wantsNeural =
      !!ep &&
      (selectedVoiceURI.startsWith("neural:") ||
        !synth ||
        !browserMatch ||
        baseLang(currentLang) === "si");

    state = "playing";

    if (wantsNeural) {
      mode = "endpoint";
      const voiceId = pickNeuralVoice(currentLang, selectedVoiceURI);
      playNextEndpoint(id, ep, voiceId);
      return;
    }

    if (!synth) {
      state = "idle";
      statusText = "Speech not supported";
      notify();
      return;
    }

    mode = "browser";
    if (!browserMatch && voices.length > 0 && baseLang(currentLang) !== "en") {
      statusText = `No ${langLabel(currentLang)} voice in this browser`;
    } else {
      statusText = `Reading (${langLabel(currentLang)})`;
    }
    notify();
    speakNextBrowser(id);
  };

  const pause = () => {
    if (state !== "playing") return;
    if (mode === "endpoint" && activeAudio) {
      try {
        activeAudio.pause();
        state = "paused";
        statusText = "Paused";
        notify();
      } catch {}
      return;
    }
    if (synth) {
      try {
        synth.pause();
        state = "paused";
        statusText = "Paused";
        notify();
      } catch {}
    }
  };

  const resume = () => {
    if (state !== "paused") return;
    if (mode === "endpoint" && activeAudio) {
      try {
        activeAudio.play();
        state = "playing";
        statusText = `Reading (${langLabel(currentLang)})`;
        notify();
      } catch {}
      return;
    }
    if (synth) {
      try {
        synth.resume();
        state = "playing";
        statusText = `Reading (${langLabel(currentLang)})`;
        notify();
      } catch {}
    }
  };

  const cycleSpeed = () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    if (mode === "endpoint" && activeAudio) {
      activeAudio.playbackRate = SPEEDS[speedIdx];
      notify();
      return SPEEDS[speedIdx];
    }
    if (state === "playing" && chunks.length && mode === "browser") {
      const id = ++runId;
      try {
        synth?.cancel();
      } catch {}
      notify();
      speakNextBrowser(id);
    } else {
      notify();
    }
    return SPEEDS[speedIdx];
  };

  const setVoiceURI = (uri) => {
    selectedVoiceURI = String(uri || "");
    if (state === "playing" && chunks.length) {
      const remaining = chunks.slice(chunkIdx).join(" ");
      speak(remaining, currentLang);
    } else {
      notify();
    }
  };

  return {
    get state() { return state; },
    get rate() { return SPEEDS[speedIdx]; },
    get lang() { return currentLang; },
    getVoices,
    speak,
    pause,
    resume,
    stop,
    cycleSpeed,
    setVoiceURI
  };
}
