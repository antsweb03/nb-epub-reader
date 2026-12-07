/**
 * Free Neural TTS server handler using Microsoft Edge Read Aloud voices
 * (Sinhala si-LK-ThiliniNeural / si-LK-SameeraNeural, Tamil, English, etc.).
 *
 * Mount in Vite dev server (vite.config.js) or any Node/Express backend at /api/tts.
 */
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export const DEFAULT_VOICES = {
  si: "si-LK-ThiliniNeural",
  ta: "ta-LK-SaranyaNeural",
  en: "en-US-JennyNeural",
  hi: "hi-IN-SwaraNeural",
  bn: "bn-IN-TanishaaNeural",
  ar: "ar-SA-ZariyahNeural",
  th: "th-TH-PremwadeeNeural",
  ja: "ja-JP-NanamiNeural",
  ko: "ko-KR-SunHiNeural",
  zh: "zh-CN-XiaoxiaoNeural",
  ru: "ru-RU-SvetlanaNeural",
  fr: "fr-FR-DeniseNeural",
  de: "de-DE-KatjaNeural",
  es: "es-ES-ElviraNeural",
  pt: "pt-BR-FranciscaNeural",
  it: "it-IT-ElsaNeural",
  ur: "ur-PK-UzmaNeural",
  ms: "ms-MY-YasminNeural",
  id: "id-ID-GadisNeural",
  tr: "tr-TR-EmelNeural"
};

const MAX_BODY_BYTES = 8192;
const MAX_TEXT_CHARS = 1200;
const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2,4}-[A-Za-z0-9]+Neural$/;

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function resolveVoice(lang, requestedVoice) {
  if (requestedVoice && VOICE_RE.test(requestedVoice)) {
    return requestedVoice;
  }
  const base = String(lang || "en").toLowerCase().split("-")[0];
  return DEFAULT_VOICES[base] || DEFAULT_VOICES.en;
}

export async function synthesizeSpeech({ text, lang = "en-US", voice = "", rate = 1 }) {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS);
  if (!clean) {
    throw new Error("Empty text");
  }

  const chosenVoice = resolveVoice(lang, voice);
  const clampedRate = Math.max(0.5, Math.min(2, Number(rate) || 1));
  const ratePct = Math.round((clampedRate - 1) * 100);
  const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;

  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(chosenVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(escapeXml(clean), { rate: rateStr });
    const chunks = [];
    for await (const chunk of audioStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } finally {
    try {
      tts.close();
    } catch {}
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function createTtsVitePlugin() {
  return {
    name: "nb-tts-middleware",
    configureServer(server) {
      server.middlewares.use("/api/tts", async (req, res, next) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }
        try {
          const body = await readJsonBody(req);
          const audio = await synthesizeSpeech({
            text: body.text,
            lang: body.lang,
            voice: body.voice,
            rate: body.rate
          });
          res.statusCode = 200;
          res.setHeader("Content-Type", "audio/mpeg");
          res.setHeader("Cache-Control", "no-store");
          res.end(audio);
        } catch (err) {
          res.statusCode = err && err.message === "Empty text" ? 400 : 502;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: err?.message || "TTS synthesis failed" }));
        }
      });
    }
  };
}

