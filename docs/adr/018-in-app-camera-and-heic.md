# ADR-018: In-app camera and HEIC input

Date: 2026-12-04
Status: Accepted

## Context

"Take a photo" was an `<input capture="user">`. Phones open their camera
app; desktops ignore `capture` and show a file picker, so a laptop user had
no way to take a selfie (audit F-03 / FEAT-04). iPhones shoot HEIC, which
the pickers rejected outright (F-24 / FEAT-05).

## Decision

### D1. getUserMedia dialog everywhere it works, native input as fallback

`CameraModal` (features/upload) opens when `canUseCamera()` holds: a secure
context with `navigator.mediaDevices.getUserMedia`. It asks for the front
camera (`facingMode: 'user'`, ideal 1920 px), shows a live preview, then
Retake / Use photo. The captured file goes through the same
`validateSourceFile` → `resizeImage` pipeline as a picked file. If the camera
cannot start, the dialog names the reason (blocked, no camera, in use) and
offers the native capture input. All tracks are stopped when the dialog
closes or unmounts.

### D2. The photo is what the preview showed: mirrored, 3:4

The stage is a 3:4 portrait frame with `object-fit: cover`, mirrored like a
mirror. The capture uses the same centred crop (`coverCrop`) and the same
mirroring, so nothing outside the frame the user saw is uploaded and the
hairstyle isn't flipped relative to what they judged.

### D3. HEIC is a source format, decoded by the browser only

`.heic`/`.heif` (also with an empty MIME type, as Windows reports it) pass
`validateSourceFile`; the client re-encodes to JPEG, so the api's upload
formats are unchanged. Safari decodes HEIC natively. Where the browser
can't, `resizeImage` throws `ImageDecodeError` and the user is told to use
Safari or export as JPEG.

## Alternatives considered

- **WASM HEIC decoder (libheif via `heic-to` / `heic2any`).** Works in every
  browser, but adds ~1 MB (lazy-loaded) and libheif is LGPL-3.0. Deferred:
  a licensing and size decision for the owner, worth it only if Chrome/
  Firefox users with HEIC files show up in feedback.
- **Native capture input on phones, dialog only on desktop.** The OS camera
  is better on phones, but two different flows double the QA surface; the
  roadmap chose one dialog everywhere with the native path as fallback.
  Revisit after the real-device check.
- **Unmirrored capture** (the "true" image). Rejected: the user framed and
  judged a mirrored preview.

## Consequences

- M1-17's `Permissions-Policy` must allow `camera=(self)`.
- Real iOS Safari / Android Chrome behaviour (permission prompts, front
  camera choice, orientation) can only be checked on devices; CI covers the
  flow with Chromium's fake camera (`e2e/camera.spec.ts`).
