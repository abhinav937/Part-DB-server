/*
 * This file is part of Part-DB (https://github.com/Part-DB/Part-DB-symfony).
 *
 *  Copyright (C) 2019 - 2022 Jan Böhmer (https://github.com/jbtronics)
 *
 *  This program is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU Affero General Public License as published
 *  by the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU Affero General Public License for more details.
 *
 *  You should have received a copy of the GNU Affero General Public License
 *  along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import {Controller} from "@hotwired/stimulus";

// Use the barcode-detector ponyfill directly (backed by zxing-wasm, configured in app.js).
// We scan the full camera frame at full resolution, which is required to reliably read
// dense 2D DataMatrix codes (e.g. DigiKey/Mouser EIGP114 labels) on mobile devices.
// The previous html5-qrcode implementation cropped to a small box and failed to decode
// these codes, especially on iOS/WebKit where no native BarcodeDetector exists.
import {BarcodeDetector} from "barcode-detector/ponyfill";

/* stimulusFetch: 'lazy' */

const DETECT_FORMATS = [
    "data_matrix", "qr_code", "aztec", "pdf417",
    "code_128", "code_39", "code_93", "codabar", "itf",
    "ean_13", "ean_8", "upc_a", "upc_e", "databar", "databar_expanded",
];

export default class extends Controller {
    _detector = null;
    _stream = null;
    _track = null;
    _video = null;
    _canvas = null;
    _ctx = null;
    _rafId = null;
    _busy = false;
    _lastDetect = 0;
    _submitting = false;
    _lastDecodedText = "";
    _onInfoChange = null;
    _torchOn = false;

    connect() {
        if (this._video) return; // prevent double init

        // clear last decoded barcode when info mode toggles, so the same code can be re-scanned
        const info = document.getElementById("scan_dialog_info_mode");
        if (info) {
            this._onInfoChange = () => { this._lastDecodedText = ""; };
            info.addEventListener("change", this._onInfoChange);
        }

        try {
            this._detector = new BarcodeDetector({formats: DETECT_FORMATS});
        } catch (e) {
            console.error("Could not create BarcodeDetector", e);
        }

        // Build the scanner UI inside our element
        this.element.innerHTML = "";

        this._cameraSelect = document.createElement("select");
        this._cameraSelect.className = "form-select mb-2 d-none";
        this._cameraSelect.addEventListener("change", () => this._startCamera(this._cameraSelect.value));
        this.element.appendChild(this._cameraSelect);

        // Square wrapper so the camera controls can be overlaid on the (cropped) video.
        // Detection still runs on the full camera frame; the square is purely visual.
        this._wrap = document.createElement("div");
        this._wrap.className = "position-relative mx-auto";
        this._wrap.style.width = "100%";
        this._wrap.style.aspectRatio = "1 / 1";
        this.element.appendChild(this._wrap);

        this._video = document.createElement("video");
        this._video.setAttribute("playsinline", "");
        this._video.setAttribute("muted", "");
        this._video.style.width = "100%";
        this._video.style.height = "100%";
        this._video.style.objectFit = "cover";   // fill the square, crop the edges
        this._video.style.display = "block";
        this._video.style.borderRadius = "6px";
        this._video.style.background = "#000";
        // Tap-to-focus
        this._video.style.cursor = "crosshair";
        this._video.addEventListener("click", this._onVideoTap.bind(this));
        this._wrap.appendChild(this._video);

        this._buildCameraControls();

        this._canvas = document.createElement("canvas");
        this._canvas.style.display = "none";
        this.element.appendChild(this._canvas);
        this._ctx = this._canvas.getContext("2d", {willReadFrequently: true});

        // Smaller canvas for the fast (downscaled) first detection pass
        this._smallCanvas = document.createElement("canvas");
        this._smallCanvas.style.display = "none";
        this.element.appendChild(this._smallCanvas);
        this._smallCtx = this._smallCanvas.getContext("2d", {willReadFrequently: true});

        this._start();
    }

    /** Build the (initially hidden) torch button, zoom slider and focus ring. */
    _buildCameraControls() {
        // Torch / flash toggle (top-right)
        this._torchBtn = document.createElement("button");
        this._torchBtn.type = "button";
        this._torchBtn.className = "btn btn-dark btn-sm position-absolute d-none";
        this._torchBtn.style.top = "8px";
        this._torchBtn.style.right = "8px";
        this._torchBtn.style.opacity = "0.85";
        this._torchBtn.title = "Toggle flashlight";
        this._torchBtn.innerHTML = '<i class="fas fa-bolt fa-fw"></i>';
        this._torchBtn.addEventListener("click", this._toggleTorch.bind(this));
        this._wrap.appendChild(this._torchBtn);

        // Zoom slider (bottom, full width)
        this._zoomWrap = document.createElement("div");
        this._zoomWrap.className = "position-absolute d-none d-flex align-items-center gap-2 px-2 py-1";
        this._zoomWrap.style.left = "8px";
        this._zoomWrap.style.right = "8px";
        this._zoomWrap.style.bottom = "8px";
        this._zoomWrap.style.background = "rgba(0,0,0,0.45)";
        this._zoomWrap.style.borderRadius = "6px";
        this._zoomWrap.innerHTML = '<i class="fas fa-magnifying-glass-minus fa-fw text-white"></i>';

        this._zoom = document.createElement("input");
        this._zoom.type = "range";
        this._zoom.className = "form-range";
        this._zoom.style.flex = "1";
        this._zoom.addEventListener("input", this._onZoom.bind(this));
        this._zoomWrap.appendChild(this._zoom);

        const zoomPlus = document.createElement("i");
        zoomPlus.className = "fas fa-magnifying-glass-plus fa-fw text-white";
        this._zoomWrap.appendChild(zoomPlus);
        this._wrap.appendChild(this._zoomWrap);

        // Tap-to-focus ring (visual feedback)
        this._focusRing = document.createElement("div");
        this._focusRing.className = "position-absolute";
        this._focusRing.style.width = "60px";
        this._focusRing.style.height = "60px";
        this._focusRing.style.border = "2px solid #fff";
        this._focusRing.style.borderRadius = "50%";
        this._focusRing.style.boxShadow = "0 0 0 1px rgba(0,0,0,0.4)";
        this._focusRing.style.pointerEvents = "none";
        this._focusRing.style.transform = "translate(-50%, -50%)";
        this._focusRing.style.display = "none";
        this._wrap.appendChild(this._focusRing);
    }

    async _start() {
        try {
            await this._startCamera();
            await this._listCameras();
            // rebind to a preferred (rear) camera once labels are available
            if (this._cameraSelect.value) {
                await this._startCamera(this._cameraSelect.value);
            }
            this._loop();
        } catch (e) {
            console.error("Camera init failed", e);
            document.getElementById("scanner-warning")?.classList.remove("d-none");
        }
    }

    async _startCamera(deviceId = null) {
        if (this._stream) {
            this._stream.getTracks().forEach(t => t.stop());
            this._stream = null;
        }
        const base = {
            width: {ideal: 1920},
            height: {ideal: 1080},
        };
        const constraints = deviceId
            ? {video: {...base, deviceId: {exact: deviceId}}}
            : {video: {...base, facingMode: {ideal: "environment"}}};

        this._stream = await navigator.mediaDevices.getUserMedia(constraints);
        this._track = this._stream.getVideoTracks()[0] ?? null;
        this._torchOn = false;
        this._video.srcObject = this._stream;
        await this._video.play();

        // Capabilities (torch/zoom) differ per camera, so refresh after each start
        this._refreshCameraControls();
    }

    /** Show/hide torch and zoom controls based on the active track's capabilities. */
    _refreshCameraControls() {
        const caps = this._track?.getCapabilities?.() ?? {};

        // Torch / flashlight
        if (caps.torch) {
            this._torchBtn.classList.remove("d-none");
        } else {
            this._torchBtn.classList.add("d-none");
        }
        this._torchBtn.classList.remove("active");

        // Optical zoom
        if (caps.zoom && typeof caps.zoom.max === "number" && caps.zoom.max > caps.zoom.min) {
            this._zoom.min = caps.zoom.min;
            this._zoom.max = caps.zoom.max;
            this._zoom.step = caps.zoom.step || (caps.zoom.max - caps.zoom.min) / 100;
            const current = this._track.getSettings?.().zoom;
            this._zoom.value = (typeof current === "number") ? current : caps.zoom.min;
            this._zoomWrap.classList.remove("d-none");
        } else {
            this._zoomWrap.classList.add("d-none");
        }
    }

    async _toggleTorch() {
        if (!this._track) return;
        this._torchOn = !this._torchOn;
        try {
            await this._track.applyConstraints({advanced: [{torch: this._torchOn}]});
            this._torchBtn.classList.toggle("active", this._torchOn);
        } catch (e) {
            console.warn("Torch not available", e);
            this._torchOn = false;
        }
    }

    async _onZoom() {
        if (!this._track) return;
        try {
            await this._track.applyConstraints({advanced: [{zoom: Number(this._zoom.value)}]});
        } catch (e) {
            console.warn("Zoom not available", e);
        }
    }

    _onVideoTap(event) {
        const rect = this._video.getBoundingClientRect();
        const px = event.clientX - rect.left;
        const py = event.clientY - rect.top;

        // Visual focus-ring feedback (works regardless of focus support)
        this._showFocusRing(px, py);

        // Attempt a hardware focus at the tapped point, if the camera supports it.
        const nx = Math.min(1, Math.max(0, px / rect.width));
        const ny = Math.min(1, Math.max(0, py / rect.height));
        this._focusAt(nx, ny);
    }

    _showFocusRing(px, py) {
        this._focusRing.style.left = px + "px";
        this._focusRing.style.top = py + "px";
        this._focusRing.style.display = "block";
        this._focusRing.animate(
            [
                {transform: "translate(-50%, -50%) scale(1.4)", opacity: 0},
                {transform: "translate(-50%, -50%) scale(1)", opacity: 1, offset: 0.3},
                {transform: "translate(-50%, -50%) scale(1)", opacity: 0},
            ],
            {duration: 700, easing: "ease-out"}
        ).onfinish = () => { this._focusRing.style.display = "none"; };
    }

    async _focusAt(nx, ny) {
        if (!this._track) return;
        const caps = this._track.getCapabilities?.() ?? {};
        const advanced = {};
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes("single-shot")) {
            advanced.focusMode = "single-shot";
        }
        if (caps.pointsOfInterest) {
            advanced.pointsOfInterest = [{x: nx, y: ny}];
        }
        if (Object.keys(advanced).length === 0) return; // focus control unsupported
        try {
            await this._track.applyConstraints({advanced: [advanced]});
        } catch (e) {
            // Focus control is best-effort; ignore failures.
        }
    }

    async _listCameras() {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const cams = devices.filter(d => d.kind === "videoinput");
        if (cams.length <= 1) return; // no need for a selector

        this._cameraSelect.innerHTML = "";
        cams.forEach((d, i) => {
            const opt = document.createElement("option");
            opt.value = d.deviceId;
            opt.textContent = d.label || ("Camera " + (i + 1));
            this._cameraSelect.appendChild(opt);
        });
        // Prefer a back/rear camera by label
        const back = cams.find(d => /back|rear|environment/i.test(d.label));
        if (back) this._cameraSelect.value = back.deviceId;
        this._cameraSelect.classList.remove("d-none");
    }

    _loop() {
        this._rafId = requestAnimationFrame(this._loop.bind(this));

        if (!this._detector || this._busy || this._submitting) return;
        if (!this._video || this._video.readyState < 2) return;

        // Throttle detection (the _busy flag already prevents overlapping decodes, so this
        // just caps how soon the next attempt can start after the previous one finishes).
        const now = performance.now();
        if (now - this._lastDetect < 60) return;
        this._lastDetect = now;

        const w = this._video.videoWidth, h = this._video.videoHeight;
        if (!w || !h) return;

        this._busy = true;
        this._canvas.width = w;
        this._canvas.height = h;
        this._ctx.drawImage(this._video, 0, 0, w, h);

        this._detectWithFallback(w, h).then((value) => {
            if (value) {
                this.onScanSuccess(value);
            }
        }).catch(() => {
            // ignore individual frame decode errors
        }).finally(() => {
            this._busy = false;
        });
    }

    /**
     * Detect on the current canvas. First a normal pass (the decoder binarizes
     * internally and handles standard dark-on-light codes). If that finds nothing,
     * a second pass enhances the frame for low-contrast / inverted codes — e.g. a
     * light silkscreen QR on a light PCB substrate — by grayscaling, stretching
     * contrast and inverting polarity, then tries again.
     * @returns {Promise<string|null>} the decoded value, or null
     */
    async _detectWithFallback(w, h) {
        // Pass 1 (fast): downscaled frame. QR codes decode fine at lower resolution,
        // so this is the quick common-case path and runs several times faster than full-res.
        const MAX_DIM = 1024;
        const scale = Math.min(1, MAX_DIM / Math.max(w, h));
        if (scale < 1) {
            const sw = Math.round(w * scale), sh = Math.round(h * scale);
            this._smallCanvas.width = sw;
            this._smallCanvas.height = sh;
            this._smallCtx.drawImage(this._canvas, 0, 0, sw, sh);
            let codes = await this._detector.detect(this._smallCanvas);
            if (codes && codes.length) {
                return codes[0].rawValue;
            }
        }

        // Pass 2: full resolution. Needed for dense 2D codes (e.g. DigiKey/Mouser DataMatrix)
        // that don't survive downscaling.
        let codes = await this._detector.detect(this._canvas);
        if (codes && codes.length) {
            return codes[0].rawValue;
        }

        // Pass 3: inverted + contrast-boosted full frame, for low-contrast / light-on-light
        // silkscreen codes.
        this._enhanceInverted(w, h);
        codes = await this._detector.detect(this._canvas);
        if (codes && codes.length) {
            return codes[0].rawValue;
        }

        return null;
    }

    /**
     * In-place grayscale + contrast stretch + polarity inversion of the canvas,
     * to make faint/inverted codes (light modules on a light background) decodable.
     */
    _enhanceInverted(w, h) {
        const img = this._ctx.getImageData(0, 0, w, h);
        const d = img.data;
        const contrast = 1.8;                     // >1 stretches light/dark apart
        const intercept = 128 * (1 - contrast);   // keep mid-gray fixed
        for (let i = 0; i < d.length; i += 4) {
            let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; // luma
            g = contrast * g + intercept;          // boost contrast
            g = 255 - g;                           // invert polarity
            if (g < 0) g = 0; else if (g > 255) g = 255;
            d[i] = d[i + 1] = d[i + 2] = g;
        }
        this._ctx.putImageData(img, 0, 0);
    }

    disconnect() {
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._rafId = null;

        if (this._stream) {
            this._stream.getTracks().forEach(t => t.stop());
            this._stream = null;
        }
        this._track = null;
        this._torchOn = false;
        this._video = null;
        this._lastDecodedText = "";

        const info = document.getElementById("scan_dialog_info_mode");
        if (info && this._onInfoChange) {
            info.removeEventListener("change", this._onInfoChange);
        }
        this._onInfoChange = null;
    }

    onScanSuccess(decodedText) {
        if (!decodedText) return;

        // scan once per barcode (dedup on the raw decoded value)
        if (decodedText === this._lastDecodedText) return;
        this._lastDecodedText = decodedText;
        this._submitting = true;

        const input = document.getElementById('scan_dialog_input');
        // Encode non-printable characters (e.g. the GS/RS separators in EIGP114
        // DigiKey/Mouser DataMatrix codes) as their Unicode control-picture
        // representation before assigning. iOS/WebKit strips raw C0 control
        // characters when set on a text input, which would destroy the barcode.
        // The nonprintable-char-input controller decodes these pictures back into
        // the real bytes in the hidden input that is actually submitted.
        input.value = this.encodeNonPrintableChars(decodedText);
        //Trigger nonprintable char input controller to update the hidden input value
        input.dispatchEvent(new Event('input', { bubbles: true }));

        //Submit form
        document.getElementById('scan_dialog_form').requestSubmit();

        // In info mode the page is not navigated away (a turbo-stream replaces the
        // result area), so allow scanning again shortly after.
        setTimeout(() => { this._submitting = false; }, 800);
    }

    /**
     * Encode non-printable characters as their Unicode control-picture
     * representation (e.g. 0x1D -> U+241D), mirroring the encoding used by the
     * nonprintable-char-input controller. This keeps separator bytes alive
     * through assignment to a text input on browsers (iOS/WebKit) that would
     * otherwise strip raw C0 control characters.
     */
    encodeNonPrintableChars(str) {
        return String(str).replace(/[\x00-\x1F\x7F]/g, (char) =>
            String.fromCharCode(0x2400 + char.charCodeAt(0))
        );
    }
}
