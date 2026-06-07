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
    _video = null;
    _canvas = null;
    _ctx = null;
    _rafId = null;
    _busy = false;
    _lastDetect = 0;
    _submitting = false;
    _lastDecodedText = "";
    _onInfoChange = null;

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

        this._video = document.createElement("video");
        this._video.setAttribute("playsinline", "");
        this._video.setAttribute("muted", "");
        this._video.style.width = "100%";
        this._video.style.maxWidth = "600px";
        this._video.style.borderRadius = "6px";
        this._video.style.background = "#000";
        this.element.appendChild(this._video);

        this._canvas = document.createElement("canvas");
        this._canvas.style.display = "none";
        this.element.appendChild(this._canvas);
        this._ctx = this._canvas.getContext("2d", {willReadFrequently: true});

        this._start();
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
        this._video.srcObject = this._stream;
        await this._video.play();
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

        // Throttle detection to ~8/s to keep the phone responsive
        const now = performance.now();
        if (now - this._lastDetect < 120) return;
        this._lastDetect = now;

        const w = this._video.videoWidth, h = this._video.videoHeight;
        if (!w || !h) return;

        this._busy = true;
        this._canvas.width = w;
        this._canvas.height = h;
        this._ctx.drawImage(this._video, 0, 0, w, h);

        this._detector.detect(this._canvas).then((codes) => {
            if (codes && codes.length) {
                this.onScanSuccess(codes[0].rawValue);
            }
        }).catch(() => {
            // ignore individual frame decode errors
        }).finally(() => {
            this._busy = false;
        });
    }

    disconnect() {
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._rafId = null;

        if (this._stream) {
            this._stream.getTracks().forEach(t => t.stop());
            this._stream = null;
        }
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
