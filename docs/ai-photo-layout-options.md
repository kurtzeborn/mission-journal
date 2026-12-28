# Exploring AI-assisted photo layouts

Exploration only, December 2026. No implementation or vendor choice is implied.
The existing printed-book pipeline uses PDFKit and `bookalbum.js` to arrange
photos in rows. A new approach must preserve readable captions, photo order,
featured-photo prominence, print margins and bleed, minimum effective
resolution, and a deterministic, reproducible proof.

## Options

1. **Better packing without AI.** Try multiple irregular rectangles, justified
   rows, or bounded constraint/beam search across a page or spread. Score wasted
   area, cropping, reading order, aspect ratio, featured size, and minimum
   resolution. This offers an explainable baseline and does not send family
   pictures elsewhere. It cannot know whether a crop cuts a face in half.
2. **Subject-aware crops plus deterministic packing.** Detect faces, people,
   salient objects or attention regions, and choose a focal point and crop
   window that retain them. Sharp already supports attention/entropy-based
   cropping; evaluate it first against a curated, consented set. Local models
   such as MediaPipe or ONNX Runtime could add subject boxes. Cloud Vision
   object localization is another option. Store normalized crop coordinates,
   confidence and model version, never just baked-in image bytes; allow owners
   to override or reset. Fall back to contain/letterbox when confidence is low
   or multiple subjects cannot fit.
3. **Collage templates with controlled overlaps.** Choose from a small library
   of overlapping frames, rotations and z-order, with safe zones for subjects,
   captions, gutter and trim. A constraint solver or seeded search selects and
   scores templates; cap overlap so faces and important image regions stay
   visible. Render the same geometry through PDFKit and the on-screen proof.
   Avoid overlap across the binding unless the printer explicitly supports it.
4. **Multimodal model as art director.** Ask a vision model for focal boxes,
   grouping or candidate template rankings, then validate every coordinate and
   use the deterministic renderer. This can understand semantic context but
   adds cost, privacy risk, latency, non-determinism and occasional confident
   errors. Do not let a model generate or modify documentary photographs.

## Prototype and evaluation

Start with a local packing baseline and compare it with attention cropping and
subject detection on the same diverse, explicitly consented sample. Measure
usable page area, clipped faces/subjects, minimum effective DPI, featured-photo
size, render time and owner preference; include panoramas, group photos, dark
images, captions, and gutter/trim. Proof both pages and spreads at actual print
size. Save layout choices and model versions with the book; recomputation should
not silently change an approved proof. Offer a manual crop/layout override and
an opt-out; do not identify people or infer sensitive attributes.

## Illustrative costs and constraints

Google's [Vision pricing](https://cloud.google.com/vision/pricing) bills per
image *and feature*, with the first 1,000 units per feature per month free. A
[published transcription](https://apis.io/plans/google-cloud-vision/google-cloud-vision-plans-pricing/)
lists object localization at $2.25 per 1,000 after that allowance. At 10,000
new photos in one month and one localization call each, approximately
9,000 / 1,000 x $2.25 = **$20.25**, excluding retries, other features,
networking, storage and tax. Confirm current rates and regional availability
before committing. Local inference avoids per-call charges but requires CPU or
GPU capacity, model maintenance and benchmarking; its cost is workload-specific.
Multimodal pricing depends on model, image resolution, tokenization and output:
benchmark a representative batch rather than assuming a flat per-image cost.
Cloud processing requires an explicit privacy review, vendor data-use and
retention terms, region selection and consent, especially for children.
