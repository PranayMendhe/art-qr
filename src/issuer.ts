/**
 * Wires up the "Signed code" issuer page: generate or import an ML-DSA-44
 * keypair, sign a short message, and render it as a colour code or a B/W
 * fallback set. The secret key only ever lives in memory unless the user
 * opts in to "remember this key on this device".
 */
import './style.css';
import {
  generateKeypair,
  signMessage,
  fingerprint,
  exportKeyBackup,
  importKeyBackup,
  type Keypair,
} from './signed/keys.ts';
import { renderColorCode, type RgbaBuffer } from './signed/colorCode.ts';
import { renderBWCode } from './signed/bwCode.ts';
import { splitForBWCodes } from './signed/bwChunks.ts';
import { buildShareLink } from './signed/shareLink.ts';
import { utf8Encode } from './signed/bytes.ts';
import { MAX_MESSAGE_BYTES } from './signed/envelope.ts';

const REMEMBERED_KEY_STORAGE = 'art-qr-signed-issuer-key';

function rgbaToCanvas(buffer: RgbaBuffer): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer.data), buffer.width, buffer.height), 0, 0);
  return canvas;
}

function downloadCanvas(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

function slugify(text: string): string {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'issuer';
}

function initIssuer(): void {
  const labelInput = document.querySelector<HTMLInputElement>('#issuer-label')!;
  const generateBtn = document.querySelector<HTMLButtonElement>('#generate-key-btn')!;
  const importBtn = document.querySelector<HTMLButtonElement>('#import-key-btn')!;
  const importInput = document.querySelector<HTMLInputElement>('#import-key-input')!;
  const keyInfo = document.querySelector<HTMLDivElement>('#key-info')!;
  const keyFingerprint = document.querySelector<HTMLElement>('#key-fingerprint')!;
  const rememberCheckbox = document.querySelector<HTMLInputElement>('#remember-key-checkbox')!;
  const downloadBackupBtn = document.querySelector<HTMLButtonElement>('#download-backup-btn')!;
  const shareLinkInput = document.querySelector<HTMLInputElement>('#share-link')!;
  const copyShareLinkBtn = document.querySelector<HTMLButtonElement>('#copy-share-link-btn')!;
  const keyError = document.querySelector<HTMLParagraphElement>('#key-error')!;

  const messageInput = document.querySelector<HTMLTextAreaElement>('#message-input')!;
  const byteCounter = document.querySelector<HTMLParagraphElement>('#byte-counter')!;
  const messageError = document.querySelector<HTMLParagraphElement>('#message-error')!;
  const bwCountGroup = document.querySelector<HTMLDivElement>('#bw-count-group')!;
  const renderColorBtn = document.querySelector<HTMLButtonElement>('#render-color-btn')!;
  const renderBwBtn = document.querySelector<HTMLButtonElement>('#render-bw-btn')!;
  const signedOutput = document.querySelector<HTMLDivElement>('#signed-output')!;

  const state = {
    keypair: null as Keypair | null,
    bwCount: 2,
  };

  function shareBaseUrl(): string {
    return `${location.origin}${import.meta.env.BASE_URL}scanner.html`;
  }

  function refreshShareLink(): void {
    if (!state.keypair) return;
    shareLinkInput.value = buildShareLink(shareBaseUrl(), state.keypair.publicKey, labelInput.value.trim());
  }

  function showKey(keypair: Keypair): void {
    state.keypair = keypair;
    keyFingerprint.textContent = fingerprint(keypair.publicKey);
    keyInfo.hidden = false;
    keyError.hidden = true;
    refreshShareLink();
  }

  function persistIfRemembered(): void {
    if (!state.keypair || !rememberCheckbox.checked) return;
    const backup = exportKeyBackup(state.keypair, labelInput.value.trim());
    localStorage.setItem(REMEMBERED_KEY_STORAGE, JSON.stringify(backup));
  }

  // Resume a remembered key, if any, so returning issuers don't have to re-import it.
  const remembered = localStorage.getItem(REMEMBERED_KEY_STORAGE);
  if (remembered) {
    try {
      const result = importKeyBackup(JSON.parse(remembered));
      if (result.ok) {
        labelInput.value = result.label;
        rememberCheckbox.checked = true;
        showKey(result.keypair);
      }
    } catch {
      // Ignore a corrupt remembered-key entry; the user can generate or import a fresh one.
    }
  }

  generateBtn.addEventListener('click', () => {
    showKey(generateKeypair());
    persistIfRemembered();
  });

  importBtn.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = importKeyBackup(JSON.parse(text));
      if (!result.ok) {
        keyError.textContent = result.error;
        keyError.hidden = false;
        return;
      }
      if (result.label) labelInput.value = result.label;
      showKey(result.keypair);
    } catch {
      keyError.textContent = 'Could not read that key backup file.';
      keyError.hidden = false;
    }
  });

  labelInput.addEventListener('input', () => {
    refreshShareLink();
    persistIfRemembered();
  });

  rememberCheckbox.addEventListener('change', () => {
    if (rememberCheckbox.checked) {
      persistIfRemembered();
    } else {
      localStorage.removeItem(REMEMBERED_KEY_STORAGE);
    }
  });

  downloadBackupBtn.addEventListener('click', () => {
    if (!state.keypair) return;
    const backup = exportKeyBackup(state.keypair, labelInput.value.trim());
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `art-qr-signed-key-${slugify(labelInput.value.trim())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  copyShareLinkBtn.addEventListener('click', () => {
    if (!shareLinkInput.value) return;
    void navigator.clipboard.writeText(shareLinkInput.value);
  });

  function messageBytes(): Uint8Array {
    return utf8Encode(messageInput.value);
  }

  function updateByteCounter(): void {
    const count = messageBytes().length;
    byteCounter.textContent = `${count} / ${MAX_MESSAGE_BYTES} bytes`;
    byteCounter.classList.toggle('is-over', count > MAX_MESSAGE_BYTES);
  }

  messageInput.addEventListener('input', updateByteCounter);
  updateByteCounter();

  bwCountGroup.querySelectorAll<HTMLButtonElement>('.toggle-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bwCount = Number(btn.dataset.bwCount);
      bwCountGroup.querySelectorAll<HTMLButtonElement>('.toggle-option').forEach((other) => {
        const active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', String(active));
      });
    });
  });

  function validateBeforeSigning(): Uint8Array | null {
    messageError.hidden = true;
    if (!state.keypair) {
      messageError.textContent = 'Generate or import an issuer key first.';
      messageError.hidden = false;
      return null;
    }
    const bytes = messageBytes();
    if (bytes.length === 0) {
      messageError.textContent = 'Enter a message to sign.';
      messageError.hidden = false;
      return null;
    }
    if (bytes.length > MAX_MESSAGE_BYTES) {
      messageError.textContent = `Message is too long (${bytes.length} bytes) — keep it to ${MAX_MESSAGE_BYTES} bytes or fewer.`;
      messageError.hidden = false;
      return null;
    }
    return bytes;
  }

  function clearOutput(): void {
    signedOutput.innerHTML = '';
  }

  function addOutputCard(canvas: HTMLCanvasElement, caption: string, filename: string): void {
    const card = document.createElement('div');
    card.className = 'output-card';

    const captionEl = document.createElement('p');
    captionEl.className = 'output-caption';
    captionEl.textContent = caption;

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-ghost';
    downloadBtn.textContent = 'Download PNG';
    downloadBtn.addEventListener('click', () => downloadCanvas(canvas, filename));

    card.append(canvas, captionEl, downloadBtn);
    signedOutput.appendChild(card);
  }

  renderColorBtn.addEventListener('click', () => {
    if (!validateBeforeSigning()) return;
    const envelope = signMessage(state.keypair!, messageInput.value);
    const rendered = renderColorCode(envelope, { modulePixels: 8 });
    const canvas = rgbaToCanvas(rendered);
    canvas.className = 'signed-canvas';

    clearOutput();
    addOutputCard(canvas, `Colour code · version ${rendered.version} · EC ${rendered.errorCorrectionLevel}`, 'art-qr-signed-color.png');
  });

  renderBwBtn.addEventListener('click', () => {
    if (!validateBeforeSigning()) return;
    const envelope = signMessage(state.keypair!, messageInput.value);
    const chunks = splitForBWCodes(envelope, state.bwCount);

    clearOutput();
    chunks.forEach((chunk, index) => {
      const rendered = renderBWCode(chunk, { modulePixels: 8 });
      const canvas = rgbaToCanvas(rendered);
      canvas.className = 'signed-canvas';
      addOutputCard(canvas, `B/W code ${index + 1} of ${chunks.length}`, `art-qr-signed-bw-${index + 1}-of-${chunks.length}.png`);
    });
  });
}

initIssuer();
