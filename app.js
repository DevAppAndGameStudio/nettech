"use strict";

// Okunan barkod bu adresin sonuna eklenir.
const BASE_URL = "https://nettechservis.com/top/";
const SCAN_INTERVAL_MS = 120;
const MAX_SCAN_WIDTH = 1280;

const $ = (id) => document.getElementById(id);
const view = $("view"), video = $("video"), frame = $("frame"), camLabel = $("camLabel");
const startBtn = $("startBtn"), controls = $("controls");
const switchBtn = $("switchBtn"), torchBtn = $("torchBtn"), stopBtn = $("stopBtn");
const statusEl = $("status");

const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });

let stream = null;
let facing = "environment";
let session = 0;          // Her aç/kapat işleminde artar; eski işlemleri geçersiz kılar.
let resumeOnShow = false;
let opening = false;      // Kod okundu, ürün ekranı açılmak üzere.

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.className = isError ? "error" : "";
}

/* ---------- Barkod -> adres ---------- */

// Barkod metninden ürün kodunu çıkarır; ürün kodu değilse null döner.
function extractCode(text) {
  const value = String(text).trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const last = new URL(value).pathname.split("/").filter(Boolean).pop() || "";
      return /^\d{6,14}$/.test(last) ? last : null;
    } catch {
      return null;
    }
  }
  const compact = value.replace(/\s+/g, "");
  return /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(compact) ? compact : null;
}

function openProduct(code) {
  if (opening) return;
  opening = true;
  setStatus("Okundu: " + code + " – ürün açılıyor…");
  view.classList.add("found");
  if (navigator.vibrate) navigator.vibrate(80);
  // Kısa bekleme: kullanıcı okunan numarayı görebilsin.
  setTimeout(() => {
    history.pushState(null, "", "#" + encodeURIComponent(code));
    render();
  }, 400);
}

/* ---------- Ekranlar ---------- */

// Adresteki #barkod varsa ürün ekranını, yoksa kamera ekranını gösterir.
// Böylece telefonun geri tuşu ve sayfa yenileme de doğru çalışır.
function render() {
  let code = null;
  try { code = extractCode(decodeURIComponent(location.hash.slice(1))); } catch { /* bozuk adres */ }

  opening = false;
  resumeOnShow = false;
  stopCamera();
  const oldFrame = $("productBody").querySelector("iframe");
  if (oldFrame) oldFrame.remove();
  $("product").hidden = !code;
  document.body.classList.toggle("product-open", Boolean(code));
  if (!code) return;

  $("manual").value = "";
  $("loading").hidden = false;
  const page = document.createElement("iframe");
  page.title = "Ürün " + code;
  page.addEventListener("load", () => { $("loading").hidden = true; });
  page.src = BASE_URL + encodeURIComponent(code);
  $("productBody").append(page);
}

function closeProduct() {
  history.pushState(null, "", location.pathname + location.search);
  render();
}

/* ---------- Kod çözücü ---------- */

let decoderReady = null;
function loadDecoder() {
  if (!window.ZXingWASM) return Promise.reject(new Error("decoder"));
  if (!decoderReady) {
    decoderReady = Promise.resolve(ZXingWASM.prepareZXingModule({
      overrides: { locateFile: (path) => new URL("vendor/" + path, document.baseURI).href },
      fireImmediately: true
    })).catch((err) => { decoderReady = null; throw err; });
  }
  return decoderReady;
}

const READ_OPTIONS = {
  formats: ["EAN13", "EAN8", "UPCA", "UPCE", "Code128", "Code39", "QRCode"],
  tryHarder: true,
  maxNumberOfSymbols: 1
};

// Ekrandaki çerçevenin videoda karşılık geldiği bölgeyi kopyalar (object-fit: cover).
function grabFrame() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const box = view.getBoundingClientRect(), f = frame.getBoundingClientRect();
  if (!vw || !vh || !box.width || !box.height) return null;
  const scale = Math.max(box.width / vw, box.height / vh);
  const sw = f.width / scale, sh = f.height / scale;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2;   // Çerçeve tam ortadadır.
  const ratio = Math.min(1, MAX_SCAN_WIDTH / sw);
  canvas.width = Math.round(sw * ratio);
  canvas.height = Math.round(sh * ratio);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function scanLoop(id) {
  let previous = null;
  while (id === session && !opening) {
    try {
      const image = video.readyState >= 2 ? grabFrame() : null;
      const [result] = image ? await ZXingWASM.readBarcodes(image, READ_OPTIONS) : [];
      if (id !== session) return;
      if (result && result.text) {
        const code = extractCode(result.text);
        if (!code) {
          setStatus("Bu kod bir ürün barkodu değil. Başka bir kod okutun.", true);
        } else if (code === previous) {
          openProduct(code);   // Yanlış okumaya karşı aynı kod iki kez görülmeli.
          return;
        }
        previous = code;
      }
    } catch (err) {
      console.error("Okuma hatası:", err);
    }
    await new Promise((resolve) => setTimeout(resolve, SCAN_INTERVAL_MS));
  }
}

/* ---------- Kamera ---------- */

function cameraError(err) {
  switch (err && err.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Kamera izni kapalı. Tarayıcı ayarlarından bu siteye kamera izni verip sayfayı yenileyin.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "Bu cihazda kamera bulunamadı. Numarayı elle girebilirsiniz.";
    case "NotReadableError":
    case "AbortError":
      return "Kamera başka bir uygulamada açık olabilir. O uygulamayı kapatıp tekrar deneyin.";
    default:
      return "Kamera açılamadı (" + ((err && (err.name || err.message)) || "bilinmeyen hata") + "). Numarayı elle girebilirsiniz.";
  }
}

// Hangi kameranın açıldığını tahmin etmez, cihazın bildirdiği bilgiyi kullanır.
function detectFacing(track) {
  const reported = track.getSettings ? track.getSettings().facingMode : "";
  if (reported === "environment" || reported === "user") return reported;
  if (/back|rear|environment|arka/i.test(track.label)) return "environment";
  if (/front|user|facetime|ön/i.test(track.label)) return "user";
  return "";
}

function releaseCamera() {
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
}

function stopCamera(message = "", isError = false) {
  session++;
  releaseCamera();
  view.hidden = true;
  view.classList.remove("found");
  controls.hidden = true;
  startBtn.hidden = false;
  startBtn.disabled = false;
  setStatus(message, isError);
}

async function startCamera() {
  if (!window.isSecureContext) {
    setStatus("Kamera yalnızca https:// adresinde çalışır.", true);
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("Bu tarayıcı kamerayı desteklemiyor. Sayfayı Safari veya Chrome'da açın.", true);
    return;
  }

  const id = ++session;
  releaseCamera();
  startBtn.disabled = true;
  switchBtn.disabled = true;
  torchBtn.hidden = true;
  torchBtn.setAttribute("aria-pressed", "false");
  setStatus("Kamera açılıyor… İzin sorulursa \"İzin Ver\"e dokunun.");

  try {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    if (id !== session) {   // Beklerken kapatıldı.
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = media;
    const track = media.getVideoTracks()[0];
    track.addEventListener("ended", () => {
      if (id === session) stopCamera("Kamera bağlantısı kesildi. Tekrar açabilirsiniz.", true);
    });

    // Önce görüntü alanı görünür olur, sonra video başlatılır.
    view.hidden = false;
    startBtn.hidden = true;
    controls.hidden = false;
    const actual = detectFacing(track);
    camLabel.textContent = actual === "environment" ? "Arka kamera" : actual === "user" ? "Ön kamera" : (track.label || "Kamera");
    video.classList.toggle("mirror", actual === "user");
    video.srcObject = media;
    await video.play();
    if (id !== session) return;

    const caps = track.getCapabilities ? track.getCapabilities() : {};
    torchBtn.hidden = !caps.torch;
    if (caps.focusMode && caps.focusMode.includes("continuous")) {
      track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    }
  } catch (err) {
    if (id === session) stopCamera(cameraError(err), true);
    return;
  } finally {
    if (id === session) switchBtn.disabled = false;
  }

  try {
    setStatus("Okuyucu hazırlanıyor…");
    await loadDecoder();
  } catch (err) {
    console.error(err);
    if (id === session) setStatus("Okuyucu yüklenemedi. İnternetinizi kontrol edip sayfayı yenileyin.", true);
    return;
  }
  if (id !== session) return;
  setStatus("Barkodu çerçevenin içine getirin.");
  scanLoop(id);
}

/* ---------- Olaylar ---------- */

startBtn.addEventListener("click", startCamera);
stopBtn.addEventListener("click", () => stopCamera());
switchBtn.addEventListener("click", () => {
  facing = facing === "environment" ? "user" : "environment";
  startCamera();
});
torchBtn.addEventListener("click", async () => {
  const on = torchBtn.getAttribute("aria-pressed") !== "true";
  try {
    await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
    torchBtn.setAttribute("aria-pressed", String(on));
  } catch {
    setStatus("Işık açılamadı.", true);
  }
});

$("manualForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = extractCode($("manual").value);
  if (code) openProduct(code);
  else setStatus("Geçerli bir barkod numarası girin.", true);
});

$("homeBtn").addEventListener("click", closeProduct);
$("queryBtn").addEventListener("click", () => {
  closeProduct();
  startCamera();
});
window.addEventListener("popstate", render);

// Arka plana geçince kamerayı bırak, dönünce yeniden aç.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (stream && !opening) {
      resumeOnShow = true;
      stopCamera();
    }
  } else if (resumeOnShow) {
    resumeOnShow = false;
    startCamera();
  }
});

// Başka bir siteden "geri" ile dönülünce sayfa yeniden kullanılabilir olsun.
window.addEventListener("pagehide", releaseCamera);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) render();
});

render();
