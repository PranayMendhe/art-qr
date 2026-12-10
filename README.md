# Art QR

Turn any link or photo into a beautiful, fully scannable QR code — right in
your browser. No accounts, no watermark, no analytics, no server.

**Live app:** https://pranaymendhe.github.io/art-qr/

## Features

- **Landing gallery** — an animated showcase of procedurally generated art QR
  codes, switchable between "Spiral" and "Orbit" layouts. Every example image
  is drawn at runtime on `<canvas>` (gradients, blobs, stripes, sunsets,
  circles, noise) — nothing is a static asset.
- **Editor** — upload any image (file picker or drag-and-drop), or generate a
  random sample image, then paste a link or any text to encode.
- **Live halftone preview** — your photo fills each QR module as a small
  dot sized and colored by that module's bit, with the finder, timing,
  alignment, and format/version-info patterns always kept solid so the code
  stays reliably scannable at error-correction level **H**.
- **Full control** — zoom, position, brightness, contrast, saturation,
  grayscale, dot size, dot shape (circle/square), and image strength/blend,
  each with its own reset, plus a global reset.
- **Style presets** — Plain, Clean card (rounded white card with shadow), and
  Stamp (perforated postage-stamp border on warm paper).
- **QR info & guidance** — shows the code's version and module size, warns
  when a link is getting long enough to produce a dense code, and gives a
  clear error if the text is too long to fit at error-correction level H.
- **Export** — download a PNG at 1×, 2×, 4×, 6×, or 8×, rendered at full
  resolution offscreen, with the final pixel dimensions shown before you
  download.

## Signed code

A second mode, separate from the art QR editor: **Signed code** lets an
issuer sign a short message with a post-quantum keypair
([ML-DSA-44](https://www.npmjs.com/package/@noble/post-quantum)) and turn it
into a code that a scanner can verify offline — no backend, no accounts,
nothing leaves either browser.

- **Issuer page** (`issuer.html`) — generate or import an ML-DSA-44 keypair
  (the secret key is generated in your browser and stored there only if you
  opt in to "remember this key on this device"), sign a short message
  (≤200 bytes), and render it as either:
  - a **colour code**: one image made of 3 overlaid binary QR symbols (a
    CMY-style ink composite — cyan/magenta/yellow layers separated back out
    by colour channel), packing the whole signed envelope into a single
    scan, or
  - a **B/W fallback**: the same signed envelope split across 2–3 plain
    black-and-white QR codes, for black-and-white printing.

  The issuer can also download a full key backup (secret + public key, as
  JSON) and share their public key as a link
  (`scanner.html#trust=<key>&label=<name>`).

- **Scanner page** (`scanner.html`) — scans with the rear camera or an
  uploaded photo (multiple files for a B/W set), reassembles the pieces,
  and checks the signature against a local **trust store** of public keys
  you've explicitly added. Opening a shared key link shows a confirm dialog
  (label + fingerprint) before anything is trusted. Results are one of:
  **VALID** (signature checks out against a trusted key), **INVALID**
  (signature doesn't match), or **UNKNOWN ISSUER** (the signing key isn't
  one you trust) — a valid signature from an untrusted key is always
  reported as unknown, never as valid.

**Trust model:** the public key is never embedded in the code itself —
only an 8-byte key id (derived from it) is. A scanner can only reach
"VALID" for a key id it already trusts, added either by pasting a public
key or by confirming a share link. There is no central authority; trust is
local to each scanner's browser.

**Limitations:** colour codes need decent colour printing or a good screen
to scan reliably — use the B/W fallback for black-and-white printing.
Camera scanning depends on lighting and focus like any QR code. This is a
demonstration of post-quantum signing in the browser, not an audited
security product — don't use it for anything where a forged or
unverifiable code would cause real harm.

## Privacy

Everything — image processing, QR generation, and rendering — happens
entirely in your browser. No image, link, or text you enter is ever sent
anywhere. There's no backend, no account system, and no analytics.

## Local development

```bash
npm install
npm run dev       # start the dev server
npm test          # run the renderer/decode test suite (vitest + jsQR)
npm run build     # type-check and produce a production build in dist/
```

## How it works

The QR matrix comes from the [`qrcode`](https://www.npmjs.com/package/qrcode)
package at error-correction level H. The renderer (`src/render.ts`) is a pure,
environment-agnostic function that draws onto any Canvas2D-like surface —
which is what lets the test suite render real art QR codes in Node (via
`@napi-rs/canvas`) and decode the exported pixels with
[`jsQR`](https://www.npmjs.com/package/jsqr) to assert they still scan
correctly across presets, scales, slider settings, and input lengths.

## License

MIT — see [LICENSE](LICENSE).
