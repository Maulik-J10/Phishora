# Phishora

Modern anti-phishing defense platform featuring a high-performance, glitch-free green ASCII shield hero animation.

## Hero Animation Highlights

- **Continuously mutating green ASCII field** rendered on an opaque HTML5 `<canvas>`.
- **Smooth joining shield animation**: glyphs glide along curved Bezier trajectories with quintic deceleration (`easeOutQuint`) to lock cleanly into a sharp shield silhouette with an inner checkmark emblem.
- **Zero-stutter / zero-glitch engineering**:
  - Pre-rendered offscreen monospace **glyph sprite atlas** (no per-frame `fillText()` overhead or font-hinting jitter).
  - Flat `TypedArray` buffers (zero per-frame allocations / GC pauses).
  - Delta-time clamped `requestAnimationFrame` loop with tab-visibility pause/resume.
  - No `ctx.shadowBlur` in the hot render loop; ambient glow is composited in pure CSS.
  - Respects `prefers-reduced-motion`.
- **Interactive**: hover over the shield for a soft phosphor ripple, or click **Replay Formation** to watch the shield assemble again.

## Quick Start

Open `index.html` directly in any modern browser, or serve it locally:

```bash
npx serve .
```
