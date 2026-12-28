# Exploring videos and a mission vlog

Exploration only, December 2026. This is not a commitment to ingest, host,
generate, or display video.

## Experiences and sources

Owners could explicitly upload a clip, select videos from Google Photos, or
attach one to an existing letter. Show a poster, duration and play control among
photos in the album and beside the relevant letter; a filter could distinguish
photos and videos. Do not autoplay sound. Provide captions, keyboard controls,
transcripts where possible, progress and an understandable processing/error
state. Keep originals and derived versions separate and make deletion remove both.

Google's [Picker API](https://developers.google.com/photos/picker/guides/media-items)
requires the user to select items and grant the read-only picker scope. Its
media URLs expire after 60 minutes (or earlier on revocation) and require an
OAuth bearer token; `=dv` retrieves a transcoded video when processing is ready.
They are not permanent public embeds. Confirm Google policies, consent, quota,
retention and permitted storage before designing a copy/import flow; do not
assume access to an entire Google Photos library. A letter may contain a
third-party link rather than media bytes: support only providers and link types
whose permissions and embedding terms have been checked, and do not fetch
arbitrary URLs without SSRF and size controls.

## Hosting and assembly

- **External links:** least implementation and storage, but links can expire,
  require another login or disclose viewing activity; do not iframe unknown
  links. Explain when the reader leaves the private archive.
- **Managed streaming:** e.g. Cloudflare Stream, with adaptive HLS/DASH,
  transcoding and a player. Its videos are public to anyone with the ID by
  default; [require signed URLs](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/)
  and issue short-lived tokens only after checking the archive ACL. Consider
  revocation latency, thumbnail protection and download permissions.
- **Self-managed:** private object storage, queued FFmpeg transcodes, manifests,
  range requests and a controlled player; more control, but operational work,
  abuse protection, codec compatibility, resource limits and egress costs.

An opt-in full-mission vlog could assemble a chronological timeline of selected
clips and photos. An owner chooses clips, music rights, start/end points and
chapter titles; FFmpeg can stitch and transcode deterministically. Optional
speech-to-text, scene detection and a multimodal model could suggest highlights,
captions or a rough cut, but must never publish automatically or invent events.
Provide an editable preview, source attribution and a re-renderable edit
decision list. Background jobs need quotas, progress, retries, cancellation,
malware/file validation and cleanup of failed or superseded outputs.

## Printing, privacy and cost

Paper cannot play video. A book could show a selected still and caption with an
optional QR link to an authenticated archive; a printed QR is durable and
shareable, so never encode a permanent bearer URL. The link should explain
sign-in and fail safely after deletion or access revocation. A still-only
fallback is necessary for offline books and inaccessible or deleted video.

Obtain permission from the missionary, uploader and identifiable participants
(including guardians for minors); address music, location metadata and
third-party copyrights. Give owners controls to exclude clips from AI, revoke
access, delete originals, derivatives, transcripts and generated montages, and
understand third-party retention. Do not enable public indexing or use private
clips to train models without explicit permission.

For illustration, [Cloudflare Stream pricing](https://developers.cloudflare.com/stream/pricing/)
is $5/month per prepaid 1,000 minutes of storage and $1 per 1,000 delivered
minutes, with ingress and encoding included. A 1,000-minute library with
10,000 minutes watched in a month is **$15/month** ($5 + $10), before taxes,
other services, retries or AI; a second 1,000-minute storage block is another
$5. Buffering and downloads count toward delivery. Montage outputs consume
additional storage and playback. AI transcription, highlight selection,
compute, storage of originals, support and egress depend on the chosen service
and footage length; obtain provider quotes and benchmark representative clips
before promising a price.
