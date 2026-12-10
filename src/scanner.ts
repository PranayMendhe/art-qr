/**
 * Wires up the "Signed code" scanner page: rear-camera scanning and file
 * upload, trust-store management (including the `#trust=` share-link
 * confirm flow), and verification of both colour codes and B/W fallback
 * sets against the keys this browser has chosen to trust.
 */
import './style.css';
import { fingerprint, importPublicKey, verifyEnvelopeBytes, type VerifyResult } from './signed/keys.ts';
import { LocalStorageTrustStore, makeTrustedKey } from './signed/trustStore.ts';
import { decodeColorCode, type RgbaBuffer } from './signed/colorCode.ts';
import { decodeBWCode } from './signed/bwCode.ts';
import { BWMerger } from './signed/bwChunks.ts';
import { parseTrustFragment } from './signed/shareLink.ts';
import { decodeEnvelope } from './signed/envelope.ts';
import { toBase64Url } from './signed/bytes.ts';

const SCAN_INTERVAL_MS = 350;
/** File uploads are one-shot, not a scan loop, so they can afford a far more generous decode budget. */
const FILE_UPLOAD_DECODE_TIME_BUDGET_MS = 2000;

function imageDataFromCanvas(canvas: HTMLCanvasElement): RgbaBuffer {
  const ctx = canvas.getContext('2d')!;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: data.width, height: data.height, data: data.data };
}

async function loadImageAsBuffer(file: File): Promise<RgbaBuffer> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  return imageDataFromCanvas(canvas);
}

function initScanner(): void {
  const trustStore = new LocalStorageTrustStore(localStorage);
  const bwMerger = new BWMerger();

  const video = document.querySelector<HTMLVideoElement>('#camera-video')!;
  const cameraStartBtn = document.querySelector<HTMLButtonElement>('#camera-start-btn')!;
  const cameraStopBtn = document.querySelector<HTMLButtonElement>('#camera-stop-btn')!;
  const cameraError = document.querySelector<HTMLParagraphElement>('#camera-error')!;
  const dropzone = document.querySelector<HTMLDivElement>('#scan-dropzone')!;
  const fileInput = document.querySelector<HTMLInputElement>('#scan-file-input')!;

  const trustedKeyList = document.querySelector<HTMLUListElement>('#trusted-key-list')!;
  const trustedKeyEmpty = document.querySelector<HTMLParagraphElement>('#trusted-key-empty')!;
  const pasteLabelInput = document.querySelector<HTMLInputElement>('#paste-key-label')!;
  const pasteKeyInput = document.querySelector<HTMLInputElement>('#paste-key-input')!;
  const addTrustedKeyBtn = document.querySelector<HTMLButtonElement>('#add-trusted-key-btn')!;
  const trustError = document.querySelector<HTMLParagraphElement>('#trust-error')!;

  const trustDialog = document.querySelector<HTMLDivElement>('#trust-dialog')!;
  const trustDialogLabel = document.querySelector<HTMLElement>('#trust-dialog-label')!;
  const trustDialogFingerprint = document.querySelector<HTMLElement>('#trust-dialog-fingerprint')!;
  const trustDialogConfirmBtn = document.querySelector<HTMLButtonElement>('#trust-dialog-confirm-btn')!;
  const trustDialogCancelBtn = document.querySelector<HTMLButtonElement>('#trust-dialog-cancel-btn')!;

  const resultPanel = document.querySelector<HTMLDivElement>('#result-panel')!;
  const resultStatus = document.querySelector<HTMLParagraphElement>('#result-status')!;
  const resultProgress = document.querySelector<HTMLParagraphElement>('#result-progress')!;
  const resultMessage = document.querySelector<HTMLParagraphElement>('#result-message')!;
  const resultIssuer = document.querySelector<HTMLParagraphElement>('#result-issuer')!;
  const resultIssuerLabel = document.querySelector<HTMLElement>('#result-issuer-label')!;
  const resultFingerprintRow = document.querySelector<HTMLParagraphElement>('#result-fingerprint-row')!;
  const resultFingerprint = document.querySelector<HTMLElement>('#result-fingerprint')!;

  let mediaStream: MediaStream | null = null;
  let cameraLoopHandle = 0;
  let lastScanAt = 0;
  let busy = false;

  // --- Result panel -------------------------------------------------------

  function showStatus(status: string, statusText: string): void {
    resultPanel.dataset.status = status;
    resultStatus.textContent = statusText;
    resultStatus.hidden = false;
    resultProgress.hidden = true;
    resultMessage.hidden = true;
    resultIssuer.hidden = true;
    resultFingerprintRow.hidden = true;
  }

  function showProgress(received: number, total: number): void {
    resultPanel.dataset.status = 'scanning';
    resultStatus.textContent = 'Scanning a B/W fallback set…';
    resultProgress.textContent = `${received} of ${total} pieces scanned`;
    resultProgress.hidden = false;
    resultMessage.hidden = true;
    resultIssuer.hidden = true;
    resultFingerprintRow.hidden = true;
  }

  function showVerifyResult(result: VerifyResult): void {
    if (result.status === 'valid') {
      resultPanel.dataset.status = 'valid';
      resultStatus.textContent = 'VALID';
    } else if (result.status === 'invalid') {
      resultPanel.dataset.status = 'invalid';
      resultStatus.textContent = 'INVALID — signature does not match.';
    } else if (result.status === 'unknown-issuer') {
      resultPanel.dataset.status = 'unknown-issuer';
      resultStatus.textContent = 'UNKNOWN ISSUER — this key is not trusted on this device.';
    } else {
      resultPanel.dataset.status = 'malformed';
      resultStatus.textContent = result.error ?? 'Could not read this code.';
    }
    resultStatus.hidden = false;
    resultProgress.hidden = true;

    resultMessage.hidden = result.message === undefined;
    if (result.message !== undefined) resultMessage.textContent = `“${result.message}”`;

    resultIssuer.hidden = result.issuerLabel === undefined;
    if (result.issuerLabel !== undefined) resultIssuerLabel.textContent = result.issuerLabel;

    resultFingerprintRow.hidden = result.fingerprint === undefined;
    if (result.fingerprint !== undefined) resultFingerprint.textContent = result.fingerprint;
  }

  // --- Decoding -------------------------------------------------------

  async function handleFrame(buffer: RgbaBuffer, options: { timeBudgetMs?: number } = {}): Promise<boolean> {
    const color = decodeColorCode(buffer, options);
    if (color.ok) {
      const result = await verifyEnvelopeBytes(color.envelope, trustStore);
      showVerifyResult(result);
      return true;
    }

    const bwChunkBytes = decodeBWCode(buffer);
    if (!bwChunkBytes) return false;

    const add = bwMerger.addChunk(bwChunkBytes);
    if (!add.ok) {
      showStatus('malformed', add.error);
      return true;
    }
    const progressTotal = add.progress.total ?? add.progress.received;
    showProgress(add.progress.received, progressTotal);
    if (!add.complete) {
      return true;
    }

    const merged = bwMerger.mergedEnvelope();
    bwMerger.reset();
    if (!merged) {
      showStatus('malformed', 'Could not reassemble the B/W code set.');
      return true;
    }
    const decoded = decodeEnvelope(merged);
    if (!decoded.ok) {
      showStatus('malformed', decoded.error);
      return true;
    }
    const result = await verifyEnvelopeBytes(merged, trustStore);
    showVerifyResult(result);
    return true;
  }

  // --- Camera -------------------------------------------------------

  const captureCanvas = document.createElement('canvas');

  function cameraTick(): void {
    cameraLoopHandle = requestAnimationFrame(cameraTick);
    if (busy || video.readyState < video.HAVE_CURRENT_DATA) return;
    const now = performance.now();
    if (now - lastScanAt < SCAN_INTERVAL_MS) return;
    lastScanAt = now;

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return;

    captureCanvas.width = width;
    captureCanvas.height = height;
    const ctx = captureCanvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);

    busy = true;
    void handleFrame(imageDataFromCanvas(captureCanvas)).finally(() => {
      busy = false;
    });
  }

  cameraStartBtn.addEventListener('click', async () => {
    cameraError.hidden = true;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = mediaStream;
      await video.play();
      cameraStartBtn.hidden = true;
      cameraStopBtn.hidden = false;
      cameraLoopHandle = requestAnimationFrame(cameraTick);
    } catch (err) {
      cameraError.textContent = err instanceof Error ? err.message : 'Could not access the camera.';
      cameraError.hidden = false;
    }
  });

  function stopCamera(): void {
    cancelAnimationFrame(cameraLoopHandle);
    mediaStream?.getTracks().forEach((track) => track.stop());
    mediaStream = null;
    video.srcObject = null;
    cameraStartBtn.hidden = false;
    cameraStopBtn.hidden = true;
  }

  cameraStopBtn.addEventListener('click', stopCamera);

  // --- File upload -------------------------------------------------------

  async function handleFiles(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    let anyDetected = false;
    for (const file of Array.from(files)) {
      try {
        const buffer = await loadImageAsBuffer(file);
        if (await handleFrame(buffer, { timeBudgetMs: FILE_UPLOAD_DECODE_TIME_BUDGET_MS })) anyDetected = true;
      } catch {
        // Skip a file that fails to decode as an image; keep processing the rest.
      }
    }
    if (!anyDetected) showStatus('malformed', 'No signed code was found in those images.');
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    void handleFiles(fileInput.files);
    fileInput.value = '';
  });

  // --- Trust store -------------------------------------------------------

  async function renderTrustedKeys(): Promise<void> {
    const keys = await trustStore.list();
    trustedKeyList.innerHTML = '';
    trustedKeyEmpty.hidden = keys.length > 0;

    for (const key of keys) {
      const li = document.createElement('li');
      li.className = 'trusted-key-item';

      const info = document.createElement('span');
      info.innerHTML = `<strong>${escapeHtml(key.label || '(unlabeled)')}</strong> <code>${escapeHtml(key.fingerprint)}</code>`;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-ghost';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', async () => {
        await trustStore.remove(key.fingerprint);
        void renderTrustedKeys();
      });

      li.append(info, removeBtn);
      trustedKeyList.appendChild(li);
    }
  }

  function escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  addTrustedKeyBtn.addEventListener('click', async () => {
    trustError.hidden = true;
    const label = pasteLabelInput.value.trim();
    const raw = pasteKeyInput.value.trim();
    if (!raw) {
      trustError.textContent = 'Paste a public key first.';
      trustError.hidden = false;
      return;
    }
    try {
      const publicKey = importPublicKey(raw);
      await trustStore.add(makeTrustedKey(label, raw, fingerprint(publicKey), Date.now()));
      pasteLabelInput.value = '';
      pasteKeyInput.value = '';
      void renderTrustedKeys();
    } catch {
      trustError.textContent = 'That does not look like a valid public key.';
      trustError.hidden = false;
    }
  });

  // --- Share-link trust prompt -------------------------------------------------------

  function clearTrustFragment(): void {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }

  function maybeShowTrustPrompt(): void {
    if (!location.hash) return;
    const parsed = parseTrustFragment(location.hash);
    if (!parsed) {
      if (location.hash.includes('trust=')) {
        trustError.textContent = 'That share link has an invalid or corrupt key.';
        trustError.hidden = false;
        clearTrustFragment();
      }
      return;
    }

    trustDialogLabel.textContent = parsed.label || '(unlabeled)';
    trustDialogFingerprint.textContent = fingerprint(parsed.publicKey);
    trustDialog.hidden = false;

    const onConfirm = async () => {
      await trustStore.add(makeTrustedKey(parsed.label, toBase64Url(parsed.publicKey), fingerprint(parsed.publicKey), Date.now()));
      void renderTrustedKeys();
      finish();
    };
    const onCancel = () => finish();

    function finish(): void {
      trustDialog.hidden = true;
      trustDialogConfirmBtn.removeEventListener('click', onConfirm);
      trustDialogCancelBtn.removeEventListener('click', onCancel);
      clearTrustFragment();
    }

    trustDialogConfirmBtn.addEventListener('click', onConfirm);
    trustDialogCancelBtn.addEventListener('click', onCancel);
  }

  void renderTrustedKeys();
  maybeShowTrustPrompt();
}

initScanner();
