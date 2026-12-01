/**
 * btools Shared Export Utilities
 * - Aspect-locked Dimension Controller (PNG & Video)
 * - Deterministic WebM (VP9/VP8) & MPEG-4 (H.264/AVC1) Recorder
 * - Pure-JS QuickTime (.mov, PNG RGBA lossless / Studio BG) Muxer
 * - Studio Background Sync & Helper UI Wiring
 */

(function (global) {
  "use strict";

  /* ================================================================== *
   * 1. Pure-JS QuickTime (.mov) Muxer (PNG RGBA Codec — Alpha + RGB)
   * ================================================================== */

  function concatUint8Arrays(arrays) {
    let total = 0;
    for (let i = 0; i < arrays.length; i++) total += arrays[i].byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < arrays.length; i++) {
      out.set(arrays[i], offset);
      offset += arrays[i].byteLength;
    }
    return out;
  }

  function makeAtom(typeStr, payloadParts) {
    const payload = Array.isArray(payloadParts) ? concatUint8Arrays(payloadParts) : payloadParts;
    const out = new Uint8Array(8 + payload.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = typeStr.charCodeAt(i);
    out.set(payload, 8);
    return out;
  }

  function asciiBytes(str) {
    const arr = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) arr[i] = str.charCodeAt(i);
    return arr;
  }

  /**
   * Builds a spec-compliant Apple QuickTime (.mov) movie wrapping PNG (RGBA/RGB) or Photo-JPEG frames.
   * Supports full 32-bit RGBA transparency (codec='png ', depth=32) and compact Photo-JPEG studio backgrounds (codec='jpeg', depth=24).
   *
   * @param {Array<Uint8Array>} frameBuffers
   * @param {number} width
   * @param {number} height
   * @param {number} fps
   * @param {boolean|object} hasAlphaOrOpts
   * @returns {Blob}
   */
  function buildQuickTimeMov(frameBuffers, width, height, fps, hasAlphaOrOpts = true) {
    const opts = typeof hasAlphaOrOpts === "object"
      ? hasAlphaOrOpts
      : { hasAlpha: Boolean(hasAlphaOrOpts), codec: "png " };
    const codec = opts.codec === "jpeg" ? "jpeg" : "png ";
    const hasAlpha = codec === "png " ? (opts.hasAlpha !== false) : false;

    const count = frameBuffers.length;
    const sampleDelta = 100;
    const timescale = Math.max(1, Math.round(fps * sampleDelta));
    const totalDuration = count * sampleDelta;

    // 1. ftyp atom (20 bytes)
    const ftypPayload = new Uint8Array(12);
    const ftypDv = new DataView(ftypPayload.buffer);
    ftypPayload.set(asciiBytes("qt  "), 0);
    ftypDv.setUint32(4, 0x20050300, false);
    ftypPayload.set(asciiBytes("qt  "), 8);
    const ftyp = makeAtom("ftyp", ftypPayload); // 20 bytes

    // 2. Compute mdat offsets & sizes
    let mdatPayloadSize = 0;
    const offsets = new Uint32Array(count);
    const sizes = new Uint32Array(count);
    const mdatStartOffset = ftyp.byteLength + 8; // 20 + 8 = 28

    for (let i = 0; i < count; i++) {
      offsets[i] = mdatStartOffset + mdatPayloadSize;
      sizes[i] = frameBuffers[i].byteLength;
      mdatPayloadSize += sizes[i];
    }

    const mdatHeader = new Uint8Array(8);
    const mdatDv = new DataView(mdatHeader.buffer);
    mdatDv.setUint32(0, 8 + mdatPayloadSize, false);
    mdatHeader.set(asciiBytes("mdat"), 4);

    // 3. mvhd (100 payload bytes -> 108 total)
    const mvhdPay = new Uint8Array(100);
    const mvhdDv = new DataView(mvhdPay.buffer);
    mvhdDv.setUint32(12, timescale, false);
    mvhdDv.setUint32(16, totalDuration, false);
    mvhdDv.setUint32(20, 0x00010000, false); // preferred rate 1.0
    mvhdDv.setUint16(24, 0x0100, false);     // volume 1.0
    // Identity matrix (bytes 36..71)
    mvhdDv.setUint32(36, 0x00010000, false);
    mvhdDv.setUint32(52, 0x00010000, false);
    mvhdDv.setUint32(68, 0x40000000, false);
    mvhdDv.setUint32(96, 2, false);          // next track ID
    const mvhd = makeAtom("mvhd", mvhdPay);

    // 4. tkhd (84 payload bytes -> 92 total)
    const tkhdPay = new Uint8Array(84);
    const tkhdDv = new DataView(tkhdPay.buffer);
    tkhdDv.setUint32(0, 0x0000000f, false);  // version 0, flags: enabled|inMovie|inPreview|inPoster
    tkhdDv.setUint32(12, 1, false);          // track ID
    tkhdDv.setUint32(20, totalDuration, false);
    // Identity matrix (bytes 40..75)
    tkhdDv.setUint32(40, 0x00010000, false);
    tkhdDv.setUint32(56, 0x00010000, false);
    tkhdDv.setUint32(72, 0x40000000, false);
    tkhdDv.setUint32(76, (width << 16) >>> 0, false);
    tkhdDv.setUint32(80, (height << 16) >>> 0, false);
    const tkhd = makeAtom("tkhd", tkhdPay);

    // 5. mdhd (24 payload bytes -> 32 total)
    const mdhdPay = new Uint8Array(24);
    const mdhdDv = new DataView(mdhdPay.buffer);
    mdhdDv.setUint32(12, timescale, false);
    mdhdDv.setUint32(16, totalDuration, false);
    mdhdDv.setUint16(20, 0x55c4, false); // 'und'
    const mdhd = makeAtom("mdhd", mdhdPay);

    // 6. hdlr (Media Handler: mhlr/vide)
    const hdlrName = asciiBytes("\x0cVideoHandler");
    const hdlrPay = new Uint8Array(24 + hdlrName.byteLength);
    hdlrPay.set(asciiBytes("mhlr"), 4);
    hdlrPay.set(asciiBytes("vide"), 8);
    hdlrPay.set(asciiBytes("appl"), 12);
    hdlrPay.set(hdlrName, 24);
    const hdlr = makeAtom("hdlr", hdlrPay);

    // 7. vmhd (12 payload bytes -> 20 total, flags = 1)
    const vmhdPay = new Uint8Array(12);
    const vmhdDv = new DataView(vmhdPay.buffer);
    vmhdDv.setUint32(0, 1, false); // flags = 1 required for vmhd
    const vmhd = makeAtom("vmhd", vmhdPay);

    // 8. dinf -> dref -> url (self-contained)
    const urlPay = new Uint8Array(4);
    new DataView(urlPay.buffer).setUint32(0, 1, false); // flags = 1 self-contained
    const urlAtom = makeAtom("url ", urlPay);
    const drefPay = new Uint8Array(8);
    new DataView(drefPay.buffer).setUint32(4, 1, false); // entry count = 1
    const dref = makeAtom("dref", [drefPay, urlAtom]);
    const dinf = makeAtom("dinf", dref);

    // 9. Data Handler (dhlr/alis)
    const dHdlrName = asciiBytes("\x0bDataHandler");
    const dHdlrPay = new Uint8Array(24 + dHdlrName.byteLength);
    dHdlrPay.set(asciiBytes("dhlr"), 4);
    dHdlrPay.set(asciiBytes("alis"), 8);
    dHdlrPay.set(asciiBytes("appl"), 12);
    dHdlrPay.set(dHdlrName, 24);
    const dHdlr = makeAtom("hdlr", dHdlrPay);

    // 10. stsd -> 'png ' or 'jpeg' VisualSampleEntry (78 payload bytes -> 86 atom)
    const sampleEntryPay = new Uint8Array(78);
    const sampleDv = new DataView(sampleEntryPay.buffer);
    sampleDv.setUint16(6, 1, false);               // data ref index = 1
    sampleEntryPay.set(asciiBytes("appl"), 12);    // vendor
    sampleDv.setUint32(20, codec === "jpeg" ? 0x00000300 : 0x00000400, false); // spatial quality
    sampleDv.setUint16(24, width, false);
    sampleDv.setUint16(26, height, false);
    sampleDv.setUint32(28, 0x00480000, false);     // 72 dpi horizontal
    sampleDv.setUint32(32, 0x00480000, false);     // 72 dpi vertical
    sampleDv.setUint16(40, 1, false);              // frame count = 1
    if (codec === "jpeg") {
      sampleEntryPay[42] = 10;                     // Pascal string "Photo-JPEG"
      sampleEntryPay.set(asciiBytes("Photo-JPEG"), 43);
      sampleDv.setUint16(74, 24, false);           // 24-bit RGB
    } else {
      sampleEntryPay[42] = 3;                      // Pascal string "PNG"
      sampleEntryPay.set(asciiBytes("PNG"), 43);
      sampleDv.setUint16(74, hasAlpha ? 32 : 32, false);
    }
    sampleDv.setInt16(76, -1, false);              // no color table
    const sampleEntry = makeAtom(codec, sampleEntryPay);

    const stsdHeader = new Uint8Array(8);
    new DataView(stsdHeader.buffer).setUint32(4, 1, false); // entry count = 1
    const stsd = makeAtom("stsd", [stsdHeader, sampleEntry]);

    // 11. stts
    const sttsPay = new Uint8Array(16);
    const sttsDv = new DataView(sttsPay.buffer);
    sttsDv.setUint32(4, 1, false);
    sttsDv.setUint32(8, count, false);
    sttsDv.setUint32(12, sampleDelta, false);
    const stts = makeAtom("stts", sttsPay);

    // 12. stsc (1 sample per chunk)
    const stscPay = new Uint8Array(20);
    const stscDv = new DataView(stscPay.buffer);
    stscDv.setUint32(4, 1, false);
    stscDv.setUint32(8, 1, false);
    stscDv.setUint32(12, 1, false);
    stscDv.setUint32(16, 1, false);
    const stsc = makeAtom("stsc", stscPay);

    // 13. stsz
    const stszPay = new Uint8Array(12 + count * 4);
    const stszDv = new DataView(stszPay.buffer);
    stszDv.setUint32(8, count, false);
    for (let i = 0; i < count; i++) {
      stszDv.setUint32(12 + i * 4, sizes[i], false);
    }
    const stsz = makeAtom("stsz", stszPay);

    // 14. stco
    const stcoPay = new Uint8Array(8 + count * 4);
    const stcoDv = new DataView(stcoPay.buffer);
    stcoDv.setUint32(4, count, false);
    for (let i = 0; i < count; i++) {
      stcoDv.setUint32(8 + i * 4, offsets[i], false);
    }
    const stco = makeAtom("stco", stcoPay);

    const stbl = makeAtom("stbl", [stsd, stts, stsc, stsz, stco]);
    const minf = makeAtom("minf", [vmhd, dHdlr, dinf, stbl]);
    const mdia = makeAtom("mdia", [mdhd, hdlr, minf]);
    const trak = makeAtom("trak", [tkhd, mdia]);
    const moov = makeAtom("moov", [mvhd, trak]);

    const blobParts = [ftyp, mdatHeader, ...frameBuffers, moov];
    return new Blob(blobParts, { type: "video/quicktime" });
  }

  /* ================================================================== *
   * 1b. Unified Video Compression Profiles & Size Estimator
   * ================================================================== */

  const COMPRESSION_PROFILES = {
    web: {
      id: "web",
      label: "Web (2 Mbps / JPEG 78%)",
      bitrate: 2_000_000,
      movCodec: "jpeg",
      jpegQuality: 0.78
    },
    balanced: {
      id: "balanced",
      label: "Сбалансированный (5 Mbps / JPEG 88%)",
      bitrate: 5_000_000,
      movCodec: "jpeg",
      jpegQuality: 0.88
    },
    high: {
      id: "high",
      label: "Высокий (10 Mbps / JPEG 94%)",
      bitrate: 10_000_000,
      movCodec: "jpeg",
      jpegQuality: 0.94
    },
    master: {
      id: "master",
      label: "Мастер (25 Mbps / PNG Lossless)",
      bitrate: 25_000_000,
      movCodec: "png ",
      jpegQuality: 1.0
    }
  };

  function getCompressionInfo({ format, profileId = "balanced", hasAlpha = false, durationSeconds = 8, fps = 60, width = 1280, height = 720 }) {
    const p = COMPRESSION_PROFILES[profileId] || COMPRESSION_PROFILES.balanced;

    if (format === "mov") {
      const usePng = hasAlpha || p.movCodec === "png ";
      const codecName = usePng ? "PNG RGBA (без потерь)" : `Photo-JPEG (${Math.round(p.jpegQuality * 100)}%)`;
      const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
      const pixels = width * height;
      const bytesPerPixel = usePng ? 0.24 : (p.id === "web" ? 0.032 : p.id === "balanced" ? 0.048 : 0.075);
      const estBytes = totalFrames * pixels * bytesPerPixel;
      const estMb = (estBytes / (1024 * 1024)).toFixed(1);
      return {
        ...p,
        movActualCodec: usePng ? "png " : "jpeg",
        telemetryText: `${codecName} • ориентир: ~${estMb} МБ`
      };
    }

    const codecName = format === "mp4" ? "H.264" : "VP9";
    const mbps = (p.bitrate / 1_000_000).toFixed(0);
    const estMb = ((p.bitrate / 8) * durationSeconds / (1024 * 1024)).toFixed(1);
    return {
      ...p,
      movActualCodec: "png ",
      telemetryText: `${codecName} • ${mbps} Mbps • ориентир: ~${estMb} МБ`
    };
  }

  /* ================================================================== *
   * 2. Codec & Format Helpers
   * ================================================================== */

  function pickVideoMimeType(format) {
    if (format === "mp4") {
      const candidates = [
        "video/mp4;codecs=avc1.640028",
        "video/mp4;codecs=avc1.42E01E",
        "video/mp4;codecs=avc1",
        "video/mp4;codecs=vp9",
        "video/mp4"
      ];
      return candidates.find(m => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || null;
    }
    const webmCandidates = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ];
    return webmCandidates.find(m => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "video/webm";
  }

  /* ================================================================== *
   * 3. Aspect-Locked Dimension Controller (Manual Width & Height)
   * ================================================================== */

  /**
   * Connects Width, Height, Lock button, and Quick-Scale chips with proportional locking.
   */
  function createDimensionController({
    widthInput,
    heightInput,
    lockBtn,
    ratioBadgeEl,
    presetButtons = [],
    getBaseSize,
    roundEven = false
  }) {
    let locked = true;
    let aspect = 16 / 9;

    function clampDim(val, fallback) {
      const n = parseInt(val, 10);
      if (!Number.isFinite(n) || n < 32) return fallback;
      return Math.min(7680, Math.max(32, n));
    }

    function snap(val) {
      const v = Math.max(32, Math.round(val));
      if (!roundEven) return v;
      return v % 2 === 0 ? v : v + 1;
    }

    function updateBadge() {
      const w = clampDim(widthInput.value, 1280);
      const h = clampDim(heightInput.value, 720);
      const r = (w / Math.max(1, h)).toFixed(2);
      if (ratioBadgeEl) {
        ratioBadgeEl.textContent = locked
          ? `Пропорция зафиксирована (${r}:1)`
          : `Свободный размер (${r}:1)`;
      }
      if (lockBtn) {
        lockBtn.classList.toggle("active", locked);
        lockBtn.setAttribute("aria-pressed", String(locked));
        lockBtn.title = locked
          ? "Соотношение сторон заблокировано (нажмите для разблокировки)"
          : "Соотношение сторон разблокировано (нажмите для фиксации)";
        const lockIcon = lockBtn.querySelector(".lock-state-icon");
        if (lockIcon) lockIcon.textContent = locked ? "🔒" : "🔓";
      }
    }

    function syncFromCanvas(scale = 1) {
      const base = getBaseSize();
      const bw = Math.max(100, Math.round(base.width));
      const bh = Math.max(100, Math.round(base.height));
      aspect = bw / bh;
      const w = snap(bw * scale);
      const h = snap(w / aspect);
      widthInput.value = w;
      heightInput.value = h;
      updateBadge();
    }

    widthInput.addEventListener("input", () => {
      const raw = parseInt(widthInput.value, 10);
      if (!Number.isFinite(raw) || raw <= 0) return;
      if (locked) {
        const clampedW = Math.min(7680, Math.max(32, raw));
        heightInput.value = snap(clampedW / aspect);
      } else {
        const h = clampDim(heightInput.value, 720);
        aspect = raw / h;
      }
      updateBadge();
    });

    widthInput.addEventListener("change", () => {
      const w = snap(clampDim(widthInput.value, 1280));
      widthInput.value = w;
      if (locked) {
        heightInput.value = snap(w / aspect);
      } else {
        const h = clampDim(heightInput.value, 720);
        aspect = w / h;
      }
      updateBadge();
    });

    heightInput.addEventListener("input", () => {
      const raw = parseInt(heightInput.value, 10);
      if (!Number.isFinite(raw) || raw <= 0) return;
      if (locked) {
        const clampedH = Math.min(4320, Math.max(32, raw));
        widthInput.value = snap(clampedH * aspect);
      } else {
        const w = clampDim(widthInput.value, 1280);
        aspect = w / raw;
      }
      updateBadge();
    });

    heightInput.addEventListener("change", () => {
      const h = snap(clampDim(heightInput.value, 720));
      heightInput.value = h;
      if (locked) {
        widthInput.value = snap(h * aspect);
      } else {
        const w = clampDim(widthInput.value, 1280);
        aspect = w / h;
      }
      updateBadge();
    });

    if (lockBtn) {
      lockBtn.addEventListener("click", () => {
        locked = !locked;
        if (locked) {
          const w = clampDim(widthInput.value, 1280);
          const h = clampDim(heightInput.value, 720);
          aspect = w / Math.max(1, h);
        }
        updateBadge();
      });
    }

    presetButtons.forEach(btn => {
      btn.addEventListener("click", () => {
        const scaleAttr = btn.dataset.scale;
        const widthAttr = btn.dataset.width;
        if (scaleAttr) {
          syncFromCanvas(parseFloat(scaleAttr));
        } else if (widthAttr) {
          const base = getBaseSize();
          if (!aspect || aspect <= 0) aspect = base.width / Math.max(1, base.height);
          const targetW = snap(parseInt(widthAttr, 10));
          widthInput.value = targetW;
          heightInput.value = snap(targetW / aspect);
          updateBadge();
        }
      });
    });

    function getDimensions() {
      const w = snap(clampDim(widthInput.value, 1280));
      const h = snap(clampDim(heightInput.value, 720));
      widthInput.value = w;
      heightInput.value = h;
      return { width: w, height: h };
    }

    // Initialize once
    syncFromCanvas(1);

    return {
      syncFromCanvas,
      getDimensions,
      isLocked: () => locked
    };
  }

  /* ================================================================== *
   * 4. Unified Video Render Runner (WebM / MP4 / MOV)
   * ================================================================== */

  /**
   * Runs frame-by-frame render and downloads WebM, MP4, or QuickTime MOV.
   */
  async function runVideoExport({
    format,
    fps,
    totalFrames,
    width,
    height,
    hasAlpha,
    bitrate = 5000000,
    compressionProfile = "balanced",
    canvas,
    renderFrame,
    onProgress,
    onDone,
    onError,
    isCancelled,
    filenameBase = "btools-render"
  }) {
    const ext = format === "mp4" ? "mp4" : format === "mov" ? "mov" : "webm";
    const profile = COMPRESSION_PROFILES[compressionProfile] || COMPRESSION_PROFILES.balanced;

    // --- MOV (QuickTime PNG RGBA when alpha/master OR compact Photo-JPEG when studio bg) ---
    if (format === "mov") {
      try {
        const usePng = hasAlpha || profile.movCodec === "png ";
        const frameMime = usePng ? "image/png" : "image/jpeg";
        const frameQuality = usePng ? undefined : profile.jpegQuality;
        const frames = [];

        for (let frame = 0; frame < totalFrames; frame++) {
          if (isCancelled()) {
            onDone({ cancelled: true });
            return;
          }
          renderFrame(frame);

          const buf = await new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
              if (!blob) return reject(new Error("Canvas frame capture failed"));
              blob.arrayBuffer().then(resolve).catch(reject);
            }, frameMime, frameQuality);
          });

          frames.push(new Uint8Array(buf));
          onProgress(Math.round(((frame + 1) / totalFrames) * 100));
        }

        const movBlob = buildQuickTimeMov(frames, width, height, fps, {
          codec: usePng ? "png " : "jpeg",
          hasAlpha
        });
        triggerDownload(movBlob, `${filenameBase}.${ext}`);
        onDone({ cancelled: false, format: "mov", size: movBlob.size });
      } catch (err) {
        if (onError) onError(err);
      }
      return;
    }

    // --- WebM & MP4 (Deterministic MediaRecorder captureStream(0)) ---
    const mimeType = pickVideoMimeType(format);
    if (!mimeType) {
      const err = new Error(`Формат ${format.toUpperCase()} не поддерживается данным браузером. Используйте актуальный Chrome или Edge.`);
      if (onError) onError(err);
      return;
    }

    let stream;
    try {
      stream = canvas.captureStream(0);
    } catch (e) {
      if (onError) onError(new Error("captureStream не поддерживается этим браузером."));
      return;
    }

    const track = stream.getVideoTracks()[0];
    let recorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: bitrate
      });
    } catch (e) {
      try {
        recorder = new MediaRecorder(stream, { mimeType });
      } catch (e2) {
        if (onError) onError(e2);
        return;
      }
    }

    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const stoppedPromise = new Promise((resolve) => {
      recorder.onstop = resolve;
    });

    // Render initial frame 0 before recorder start
    renderFrame(0);
    if (track && track.requestFrame) track.requestFrame();
    recorder.start();

    const frameIntervalMs = 1000 / fps;
    const startTime = performance.now();

    for (let frame = 0; frame < totalFrames; frame++) {
      if (isCancelled()) break;

      renderFrame(frame);
      if (track && track.requestFrame) track.requestFrame();

      onProgress(Math.min(100, Math.round(((frame + 1) / totalFrames) * 100)));

      const targetTime = startTime + (frame + 1) * frameIntervalMs;
      const delay = Math.max(0, targetTime - performance.now());
      await new Promise(r => setTimeout(r, delay > 0 ? delay : 0));
    }

    await new Promise(r => setTimeout(r, 150));
    if (recorder.state === "recording") {
      recorder.stop();
    }
    await stoppedPromise;

    if (isCancelled()) {
      onDone({ cancelled: true });
      return;
    }

    const blob = new Blob(chunks, { type: mimeType });
    triggerDownload(blob, `${filenameBase}.${ext}`);
    onDone({ cancelled: false, format: ext, size: blob.size, mimeType });
  }

  function triggerDownload(blobOrUrl, filename) {
    const isBlob = blobOrUrl instanceof Blob;
    const url = isBlob ? URL.createObjectURL(blobOrUrl) : blobOrUrl;
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (isBlob) {
      setTimeout(() => URL.revokeObjectURL(url), 2500);
    }
  }

  /* ================================================================== *
   * 5. Color Swatch & Studio Background Binding Helper
   * ================================================================== */

  function normalizeHex(val, fallback = "#090b10") {
    if (!val || typeof val !== "string") return fallback;
    let s = val.trim();
    if (!s.startsWith("#")) s = "#" + s;
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    }
    return fallback;
  }

  /* ================================================================== *
   * 6. Cyclic Animation Duration Calculator ("Original Speed" 1:1)
   * ================================================================== */

  /**
   * Computes exact video duration, total frames, and speed telemetry from live settings.
   */
  function computeVideoPlan(opts) {
    const fps = Math.max(1, Number(opts.fps) || 60);
    const mode = opts.mode || "auto_original";
    const manualSec = Math.max(0.2, Math.min(300, Number(opts.manualSeconds) || 8));

    if (opts.kind === "ring") {
      const degPerSec = Math.abs(Number(opts.rotationSpeed) || 0) * 0.45;
      const vDegPerSec = opts.verticalSpin ? Math.abs(Number(opts.verticalSpeed) || 0) * 0.45 : 0;
      const effectiveDegPerSec = degPerSec > 0.01 ? degPerSec : vDegPerSec;
      const slideCount = Math.max(1, Number(opts.slideCount) || 8);

      const fullCycleSec = effectiveDegPerSec > 0.01 ? 360 / effectiveDegPerSec : 8.0;
      const stepCycleSec = effectiveDegPerSec > 0.01 ? (360 / slideCount) / effectiveDegPerSec : 2.0;

      let durationSeconds = fullCycleSec;
      let targetAngleDeg = 360;
      let isSeamlessCycle = true;
      let speedLabel = "1:1 как в оригинале";

      if (mode === "auto_step") {
        durationSeconds = stepCycleSec;
        targetAngleDeg = 360 / slideCount;
      } else if (mode === "manual_original") {
        durationSeconds = manualSec;
        targetAngleDeg = effectiveDegPerSec * manualSec;
        isSeamlessCycle = false;
      } else if (mode === "manual_fit_cycle") {
        durationSeconds = manualSec;
        targetAngleDeg = 360;
        if (effectiveDegPerSec > 0.01) {
          const factor = (fullCycleSec / manualSec).toFixed(2);
          speedLabel = `${factor}× от оригинала`;
        }
      }

      const totalFrames = Math.max(2, Math.round(durationSeconds * fps));
      const actualSec = totalFrames / fps;
      const speedText = effectiveDegPerSec > 0.01 ? `${effectiveDegPerSec.toFixed(1)}°/с` : "статично (только шейдер)";

      return {
        durationSeconds: actualSec,
        totalFrames,
        totalAngleRad: (targetAngleDeg * Math.PI) / 180,
        isSeamlessCycle,
        summaryText: `${actualSec.toFixed(2)} сек (${totalFrames} кадр.) • ${speedLabel} (${speedText})`
      };
    }

    // kind === "strip" (Slider Pixel Studio)
    const pxPerSec = Math.abs(Number(opts.scrollSpeed) || 0);
    const pitch = Math.max(10, Number(opts.pitch) || 750);
    const stripSpan = Math.max(pitch, Number(opts.stripSpan) || 4500);

    const fullCycleSec = pxPerSec > 0.5 ? stripSpan / pxPerSec : 8.0;
    const stepCycleSec = pxPerSec > 0.5 ? pitch / pxPerSec : 2.0;

    let durationSeconds = fullCycleSec;
    let totalDistancePx = pxPerSec > 0.5 ? stripSpan : 0;
    let isSeamlessCycle = true;
    let speedLabel = "1:1 как в оригинале";

    if (mode === "auto_step") {
      durationSeconds = stepCycleSec;
      totalDistancePx = pxPerSec > 0.5 ? pitch : 0;
    } else if (mode === "manual_original") {
      durationSeconds = manualSec;
      totalDistancePx = pxPerSec * manualSec;
      isSeamlessCycle = false;
    } else if (mode === "manual_fit_cycle") {
      durationSeconds = manualSec;
      totalDistancePx = pxPerSec > 0.5 ? stripSpan : 0;
      if (pxPerSec > 0.5) {
        const factor = (fullCycleSec / manualSec).toFixed(2);
        speedLabel = `${factor}× от оригинала`;
      }
    }

    const totalFrames = Math.max(2, Math.round(durationSeconds * fps));
    const actualSec = totalFrames / fps;
    const speedText = pxPerSec > 0.5 ? `${Math.round(pxPerSec)} px/с` : "пауза (только шейдер)";

    return {
      durationSeconds: actualSec,
      totalFrames,
      totalDistancePx,
      isSeamlessCycle,
      summaryText: `${actualSec.toFixed(2)} сек (${totalFrames} кадр.) • ${speedLabel} (${speedText})`
    };
  }

  /* ================================================================== *
   * 7. Slide-Exact Crop & Optimize Utility (uploads/cropped/*.webp)
   * ================================================================== */

  async function cropAndUploadSlideThumbnail({
    imgEl,
    cardWidth,
    cardHeight,
    imageAspect,
    mediaOffset,
    mediaScale,
    fitMode,
    prefix = "slide",
    scaleMultiplier = 2,
    maxEdge = 1600
  }) {
    let outW = Math.round(cardWidth * scaleMultiplier);
    let outH = Math.round(cardHeight * scaleMultiplier);
    const maxDim = Math.max(outW, outH);
    if (maxDim > maxEdge) {
      const k = maxEdge / maxDim;
      outW = Math.round(outW * k);
      outH = Math.round(outH * k);
    }
    outW = Math.max(64, outW);
    outH = Math.max(64, outH);

    const outScaleX = outW / Math.max(1, cardWidth);
    const outScaleY = outH / Math.max(1, cardHeight);

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#0f121a";
    ctx.fillRect(0, 0, outW, outH);

    const cardAspect = cardWidth / Math.max(1, cardHeight);
    let renderW, renderH;
    if (fitMode === 0) {
      if (cardAspect > imageAspect) {
        renderW = cardWidth;
        renderH = cardWidth / Math.max(0.001, imageAspect);
      } else {
        renderH = cardHeight;
        renderW = cardHeight * imageAspect;
      }
    } else {
      if (cardAspect > imageAspect) {
        renderH = cardHeight;
        renderW = cardHeight * imageAspect;
      } else {
        renderW = cardWidth;
        renderH = cardWidth / Math.max(0.001, imageAspect);
      }
    }
    renderW *= Math.max(0.01, mediaScale || 1.0);
    renderH *= Math.max(0.01, mediaScale || 1.0);

    const drawW = renderW * outScaleX;
    const drawH = renderH * outScaleY;
    const centerX = (cardWidth * 0.5 + (mediaOffset?.x || 0)) * outScaleX;
    const centerY = (cardHeight * 0.5 + (mediaOffset?.y || 0)) * outScaleY;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imgEl, centerX - drawW * 0.5, centerY - drawH * 0.5, drawW, drawH);

    let ext = "webp";
    let dataUrl = canvas.toDataURL("image/webp", 0.90);
    if (!dataUrl.startsWith("data:image/webp")) {
      ext = "jpg";
      dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    }

    let finalUrl = dataUrl;
    let sizeBytes = Math.round((dataUrl.length * 3) / 4);
    try {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image: dataUrl,
          ext,
          subdir: "cropped",
          prefix
        })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.url) {
          finalUrl = json.url;
          if (json.sizeBytes) sizeBytes = json.sizeBytes;
        }
      }
    } catch (err) {
      console.warn("Crop upload fallback to DataURL:", err);
    }

    const croppedImg = new Image();
    croppedImg.crossOrigin = "anonymous";
    await new Promise((resolve) => {
      croppedImg.onload = resolve;
      croppedImg.onerror = resolve;
      croppedImg.src = finalUrl;
    });

    return {
      url: finalUrl,
      image: croppedImg,
      width: outW,
      height: outH,
      aspect: outW / outH,
      sizeBytes
    };
  }

  global.BToolsExport = {
    buildQuickTimeMov,
    COMPRESSION_PROFILES,
    getCompressionInfo,
    pickVideoMimeType,
    createDimensionController,
    runVideoExport,
    triggerDownload,
    normalizeHex,
    computeVideoPlan,
    cropAndUploadSlideThumbnail
  };
})(window);
