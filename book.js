/**
 * Phishora — Physical 3D Curved-Fold & Progressive-Stack Book Engine (Zero Dependencies)
 *
 * Engineering overview:
 * - Self-contained WebGL 1.0 renderer (offline-safe via file:// and HTTP/HTTPS).
 * - Reusable subdivided page mesh (44×28 quads standard, 28×18 on constrained devices)
 *   deformed in the GLSL vertex shader via 24-step midpoint inextensible arc-length
 *   integration (`ARC_STEPS = 24`) — genuine corner-first lift, continuous traveling
 *   fold wave across the sheet, direction-aware forward & backward turn symmetry,
 *   rigid hardcover boards vs flexible paper leaves, and zero stretching.
 * - Curved 3D left/right page-stack geometry (`stackProg`) whose top contours match
 *   `restingBow(u)` identically (zero hollow spine gaps) with crisp per-leaf strata +
 *   protruding stepped outer-edge sheets behind the active page so turned pages
 *   accumulate visibly leaf-by-leaf on the left (forward) and right (backward).
 * - Seamless height accounting before, during, and after every turn: zero settle pop
 *   or z-index jump when a completed page unfolds onto its destination stack.
 * - Direction-independent spring-damper physics + spring camera tracking for smooth
 *   zero-snap transitions on both spread desktop and single-page portrait mobile.
 */
(() => {
  'use strict';

  const canvas = document.getElementById('book-canvas');
  const section = document.getElementById('about');
  const sourceEl = document.getElementById('book-page-source');
  const fallbackEl = document.getElementById('book-fallback');
  const prevBtn = document.getElementById('book-prev');
  const nextBtn = document.getElementById('book-next');
  const indicatorEl = document.getElementById('book-indicator');

  if (!canvas || !section || !sourceEl) return;

  // Physical two-sided leaves (preserves all 13 existing pages verbatim)
  const LEAVES = [
    { front: 'cover-front', back: 'inside-front', isCover: true }, // Leaf 0: Front cover
    { front: 'p1', back: 'p2', isCover: false },                    // Leaf 1: 01 | 02
    { front: 'p3', back: 'p4', isCover: false },                    // Leaf 2: 03 | 04 FAQs
    { front: 'p5', back: 'p6', isCover: false },                    // Leaf 3: FAQ 01 | 02
    { front: 'p7', back: 'p8', isCover: false },                    // Leaf 4: FAQ 03 | 04
    { front: 'p9', back: 'p10', isCover: false },                   // Leaf 5: FAQ 05 | 06
    { front: 'p11', back: 'p12', isCover: false },                  // Leaf 6: FAQ 07 | 08
    { front: 'inside-back', back: 'cover-back', isCover: true },    // Leaf 7: Back cover
  ];

  // Portrait single-page steps mapped directly onto the exact same physical 3D book
  const PORTRAIT_STEPS = [
    { spread: 0, side: 'right', label: 'Cover', face: 'cover-front' },
    { spread: 1, side: 'right', label: '01 / 12', face: 'p1' },
    { spread: 2, side: 'left', label: '02 / 12', face: 'p2' },
    { spread: 2, side: 'right', label: '03 / 12', face: 'p3' },
    { spread: 3, side: 'left', label: '04 / 12', face: 'p4' },
    { spread: 3, side: 'right', label: '05 / 12', face: 'p5' },
    { spread: 4, side: 'left', label: '06 / 12', face: 'p6' },
    { spread: 4, side: 'right', label: '07 / 12', face: 'p7' },
    { spread: 5, side: 'left', label: '08 / 12', face: 'p8' },
    { spread: 5, side: 'right', label: '09 / 12', face: 'p9' },
    { spread: 6, side: 'left', label: '10 / 12', face: 'p10' },
    { spread: 6, side: 'right', label: '11 / 12', face: 'p11' },
    { spread: 7, side: 'left', label: '12 / 12', face: 'p12' },
    { spread: 8, side: 'left', label: 'Back', face: 'cover-back' },
  ];

  // World-space physical book geometry
  const PAGE_W = 1.0;
  const PAGE_H = 1.35;
  const COVER_REST_Z = 0.006;
  const BASE_BOARD_GAP = 0.006;
  const LEAF_H = 0.016; // Visible paper-sheet thickness across the 6 inner leaves (~0.096 max paper block)
  const MAX_STACK_H = BASE_BOARD_GAP + 6 * LEAF_H;
  const BOARD_PAD = 0.04;
  const BOARD_THICK = 0.022;
  const GUTTER_BOW = 0.052;
  const SPREAD_HALF = PAGE_W * 0.5;

  // 3-Tier Adaptive Quality + Power-Of-Two Texture Scaling (no UA sniffing)
  const hwCores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  const devMem = typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : 4;
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const QUALITY_TIER = (hwCores <= 2 || devMem <= 2 || saveData)
    ? 'low'
    : (hwCores <= 4 || devMem <= 4)
      ? 'medium'
      : 'high';
  const isConstrained = QUALITY_TIER === 'low';
  const MESH_COLS = QUALITY_TIER === 'low' ? 26 : QUALITY_TIER === 'medium' ? 36 : 44;
  const MESH_ROWS = QUALITY_TIER === 'low' ? 16 : QUALITY_TIER === 'medium' ? 22 : 28;
  const STACK_SEGS = QUALITY_TIER === 'low' ? 12 : QUALITY_TIER === 'medium' ? 16 : 22;
  const RIM_CAP = QUALITY_TIER === 'low' ? 2 : QUALITY_TIER === 'medium' ? 3 : 5;
  const ANISO_CAP = QUALITY_TIER === 'low' ? 0 : QUALITY_TIER === 'medium' ? 4 : 8;
  const LOGICAL_W = QUALITY_TIER === 'high' ? 760 : 512;
  const LOGICAL_H = Math.round(LOGICAL_W * (PAGE_H / PAGE_W));
  const TEX_W = QUALITY_TIER === 'high' ? 1024 : 512;
  const TEX_H = QUALITY_TIER === 'low' ? 512 : 1024;
  const MAX_DPR = QUALITY_TIER === 'low' ? 1.25 : QUALITY_TIER === 'medium' ? 1.5 : 2.0;

  // Parse existing page copy verbatim from #book-page-source templates (single source of truth)
  const faceMeta = new Map();
  sourceEl.querySelectorAll('template[data-face]').forEach((tpl) => {
    const key = tpl.getAttribute('data-face');
    const frag = tpl.content;
    const labelEl = frag.querySelector('.page-label');
    const headingEl = frag.querySelector('.page-heading, .faq-question');
    const dividerEl = frag.querySelector('.divider-title');
    const textEl = frag.querySelector('.page-text');
    const numEl = frag.querySelector('.page-number');
    faceMeta.set(key, {
      label: labelEl ? labelEl.textContent.trim() : '',
      heading: headingEl ? headingEl.textContent.trim() : '',
      divider: dividerEl ? dividerEl.innerHTML.replace(/<br\s*\/?>/gi, '\n').trim() : '',
      text: textEl ? textEl.textContent.replace(/\s+/g, ' ').trim() : '',
      num: numEl ? numEl.textContent.trim() : '',
      isFaq: Boolean(frag.querySelector('.bpage-faq')),
    });
  });

  // Fallback only if WebGL context is genuinely unavailable
  function showFallback() {
    canvas.style.display = 'none';
    if (!fallbackEl) return;
    fallbackEl.hidden = false;
    let idx = 0;

    function renderFallback() {
      const step = PORTRAIT_STEPS[idx];
      const tpl = sourceEl.querySelector(`template[data-face="${step.face}"]`);
      fallbackEl.innerHTML = tpl ? tpl.innerHTML : '';
      if (indicatorEl) indicatorEl.textContent = step.label;
      if (prevBtn) prevBtn.disabled = idx <= 0;
      if (nextBtn) nextBtn.disabled = idx >= PORTRAIT_STEPS.length - 1;
    }

    if (prevBtn) prevBtn.addEventListener('click', () => { idx = Math.max(0, idx - 1); renderFallback(); });
    if (nextBtn) nextBtn.addEventListener('click', () => { idx = Math.min(PORTRAIT_STEPS.length - 1, idx + 1); renderFallback(); });
    renderFallback();
  }

  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'high-performance' }) ||
    canvas.getContext('experimental-webgl', { alpha: true, antialias: true });

  if (!gl) {
    showFallback();
    return;
  }

  // =========================================================================
  // Allocation-Free Matrix Math Helpers (Float32Array 4×4)
  // =========================================================================
  function mat4Create() {
    return new Float32Array(16);
  }

  function mat4Perspective(out, fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad * 0.5);
    const nf = 1.0 / (near - far);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) * nf;
    out[11] = -1;
    out[14] = 2 * far * near * nf;
    return out;
  }

  function mat4LookAt(out, ex, ey, ez, cx, cy, cz, ux, uy, uz) {
    let zx = ex - cx, zy = ey - cy, zz = ez - cz;
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;

    let xx = uy * zz - uz * zy;
    let xy = uz * zx - ux * zz;
    let xz = ux * zy - uy * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * ex + xy * ey + xz * ez);
    out[13] = -(yx * ex + yy * ey + yz * ez);
    out[14] = -(zx * ex + zy * ey + zz * ez);
    out[15] = 1;
    return out;
  }

  function mat4Multiply(out, a, b) {
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  // =========================================================================
  // GLSL Shaders — Traveling Fold Wave + Inextensible Paper Arc Integration
  // =========================================================================
  const PAGE_VS = `
    attribute vec2 aUV;

    uniform mat4 uVP;
    uniform float uPageW;
    uniform float uPageH;
    uniform float uGutterBow;
    uniform float uBowScale;
    uniform float uStackLeftZ;
    uniform float uStackRightZ;
    uniform float uStartZ;
    uniform float uEndZ;
    uniform mediump float uTurn;       // world-space position: 0 = right side, 1 = left side
    uniform mediump float uDir;        // +1.0 forward (right -> left), -1.0 backward (left -> right)
    uniform float uCornerBias; // -1.0 bottom corner .. +1.0 top corner
    uniform float uCurlAmp;    // spring velocity curl modulation
    uniform mediump float uIsCover;    // 1.0 rigid hardcover board, 0.0 flexible paper leaf
    uniform float uHoverPeel;  // subtle idle corner readiness lift (+right / -left)
    uniform mediump float uMode;       // 0.0 resting left, 1.0 resting right, 2.0 active turning leaf
    uniform float uOutFlare;   // subtle outer-edge overhang for stepped stacked rim leaves

    varying vec2 vUV;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vU;
    varying float vFoldShade;

    const float PI = 3.14159265359;
    const int ARC_STEPS = 24;

    float restingBow(float u, float coverFlag) {
      if (coverFlag > 0.5) return 0.0;
      return uGutterBow * uBowScale * sin(u * PI * 0.85) * (1.0 - 0.14 * u);
    }

    // Evaluate surface curvature angle alpha along leaf coordinate s (0=spine -> 1=free edge)
    // Relative progress q = 0 (start flat) -> 1 (end flat on opposite stack)
    float evalPaperAlpha(float s, float v, float q) {
      if (uIsCover > 0.5) {
        // Uniform rigid hardcover pivot (zero surface warping or normal crease seams)
        return PI * q;
      }

      float env = sin(q * PI);
      float phase = cos(q * PI);

      // Diagonal corner lift: free corner (selected by uCornerBias) initiates & leads the peel
      float cornerNorm = uCornerBias * (v - 0.5) * 2.0; // -1..+1
      float cornerLead = 0.24 * max(cornerNorm, -0.35);

      // Traveling fold center sweeps from fore-edge (0.86) inward during lift, then unrolls outward
      float foldCenter = mix(0.84, 0.42, smoothstep(0.05, 0.50, q)) +
                         mix(0.0, 0.46, smoothstep(0.50, 0.94, q));
      float dFold = (s - foldCenter) / 0.34;
      float foldPulse = exp(-dFold * dFold);

      // 1) Spine lag / spine-first settle:
      //    On lift (phase > 0): spine holds flat while free edge curls upward first.
      //    On settle (phase < 0): spine lays gently flat onto destination stack while free edge trails softly.
      float spinePin = pow(1.0 - s, 1.35);
      float spineCurve = -(0.96 + 0.18 * uCurlAmp) * env * phase * spinePin;

      // 2) Rolling fold & S-arch wave peaking across the sheet, transitioning cleanly into
      //    trailing outer-edge unfold (alpha < PI near edge on settle so edge lands last!)
      float sCurve = s * sqrt(max(s, 0.0001));
      float liftWeight = 1.0 - smoothstep(0.45, 0.86, q);
      float settleWeight = smoothstep(0.44, 0.94, q);
      float archSweep = (1.08 + 0.24 * uCurlAmp) * env * sCurve * liftWeight;
      float unfoldLag = -0.88 * env * sCurve * settleWeight;
      float foldCurl = 0.56 * env * foldPulse * (1.0 - 1.75 * settleWeight);

      // 3) Asymmetric diagonal twist across vertical corner axis
      float twist = (0.30 * cornerNorm * (0.35 + 0.65 * s)) * env;

      float alpha = PI * q + spineCurve + archSweep + unfoldLag + foldCurl + twist + cornerLead * env * (1.0 - q * 0.72);
      return clamp(alpha, -0.05, PI + 0.05);
    }

    vec3 evalTurningRaw(float u, float v, out float foldMetric) {
      float p = clamp(uTurn, 0.0, 1.0);
      float q = (uDir > 0.5) ? p : (1.0 - p);
      float dirSign = (uDir > 0.5) ? 1.0 : -1.0;

      float env = sin(q * PI);
      float edgeMask = u * u * (3.0 - 2.0 * u);

      // Smooth arc lift for covers clears arched inner paper without piercing the stack
      float coverClearance = (uIsCover > 0.5) ? env * 0.068 : 0.0;
      float spineZ = mix(uStartZ, uEndZ, smoothstep(0.0, 1.0, q)) + coverClearance;
      float endBow = restingBow(u, uIsCover);

      float widthScaled = uPageW + uOutFlare;
      float ds = (widthScaled * u) / float(ARC_STEPS);
      float x = 0.0;
      float z = spineZ;
      float alphaPrev = 0.0;
      float localCurv = 0.0;

      for (int i = 0; i < ARC_STEPS; i++) {
        float s = ((float(i) + 0.5) / float(ARC_STEPS)) * u;
        float alpha = evalPaperAlpha(s, v, q);
        if (i == ARC_STEPS - 1) {
          localCurv = abs(alpha - alphaPrev);
        }
        alphaPrev = alpha;

        // Horizontal outward progress rotated from start side (+dirSign) toward end side (-dirSign)
        x += dirSign * ds * cos(alpha);
        z += ds * sin(alpha);
      }

      // Smoothly blend resting gutter bow in near start/end without shifting mid-turn arch
      float bowFade = 1.0 - smoothstep(0.0, 0.28, env);
      z += bowFade * endBow;

      // Subtle free-corner elevation along Y axis for organic 3D diagonal peel
      float cornerNorm = uCornerBias * (v - 0.5) * 2.0;
      z += max(0.0, env * cornerNorm * 0.032 * edgeMask) * (1.0 - uIsCover);

      float y = (v - 0.5) * uPageH;

      foldMetric = clamp(localCurv * 6.5 * env, 0.0, 1.0) * (1.0 - uIsCover);
      return vec3(x, y, z);
    }

    vec3 evalPosRaw(float u, float v, out float foldMetric) {
      if (uMode > 1.5) {
        return evalTurningRaw(u, v, foldMetric);
      }
      foldMetric = 0.0;
      float sideSign = (uMode < 0.5) ? -1.0 : 1.0;
      float baseZ = (uMode < 0.5) ? uStackLeftZ : uStackRightZ;
      float z = baseZ + restingBow(u, uIsCover);

      // Subtle hover corner peel cue along the active edge
      if (uIsCover < 0.5) {
        float hoverAmt = (uMode < 0.5) ? max(0.0, -uHoverPeel) : max(0.0, uHoverPeel);
        float cornerCurve = pow(clamp(u, 0.0, 1.0), 1.8) * smoothstep(0.25, 0.0, v);
        z += hoverAmt * cornerCurve;
      }

      return vec3(sideSign * u * (uPageW + uOutFlare), (v - 0.5) * uPageH, z);
    }

    void main() {
      float u = aUV.x;
      float v = aUV.y;
      vU = u;
      vUV = aUV;

      float fMetric = 0.0;
      vec3 pos = evalPosRaw(u, v, fMetric);
      vFoldShade = fMetric;

      // Compute smooth surface normal BEFORE stack-floor clamping so normals never kink across x = 0
      float eps = 0.022;
      float uNext = min(1.0, u + eps);
      float uPrev = max(0.0, u - eps);
      float vNext = min(1.0, v + eps);
      float vPrev = max(0.0, v - eps);

      float dummy = 0.0;
      vec3 dU = evalPosRaw(uNext, v, dummy) - evalPosRaw(uPrev, v, dummy);
      vec3 dV = evalPosRaw(u, vNext, dummy) - evalPosRaw(u, vPrev, dummy);
      vec3 nrm = normalize(cross(dU, dV));
      if (uMode < 0.5) {
        nrm = -nrm;
      }

      // Clamp active turning paper vertices above stack surfaces (including cover bow clearance)
      if (uMode > 1.5) {
        float sideU = clamp(abs(pos.x) / uPageW, 0.0, 1.0);
        float floorZ = ((pos.x >= 0.0) ? uStackRightZ : uStackLeftZ) + restingBow(sideU, 0.0);
        pos.z = max(pos.z, floorZ);
      }

      vNormal = nrm;
      vWorldPos = pos;
      gl_Position = uVP * vec4(pos, 1.0);
    }
  `;

  const PAGE_FS = `
    precision mediump float;

    uniform sampler2D uFrontTex;
    uniform sampler2D uBackTex;
    uniform mediump float uTurn;
    uniform mediump float uDir;
    uniform float uIsTurningActive;
    uniform mediump float uIsCover;
    uniform mediump float uMode;

    varying vec2 vUV;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vU;
    varying float vFoldShade;

    const float PI = 3.14159265359;

    void main() {
      bool isFront = gl_FrontFacing;
      vec2 sampleUV;
      vec4 texColor;

      if (uMode < 0.5) {
        sampleUV = vec2(1.0 - vUV.x, 1.0 - vUV.y);
        texColor = texture2D(uBackTex, sampleUV);
      } else if (uMode < 1.5) {
        sampleUV = vec2(vUV.x, 1.0 - vUV.y);
        texColor = texture2D(uFrontTex, sampleUV);
      } else {
        if (isFront) {
          sampleUV = vec2(vUV.x, 1.0 - vUV.y);
          texColor = texture2D(uFrontTex, sampleUV);
        } else {
          sampleUV = vec2(1.0 - vUV.x, 1.0 - vUV.y);
          texColor = texture2D(uBackTex, sampleUV);
        }
      }

      vec3 N = normalize(vNormal);
      if (uMode > 1.5 && !isFront) N = -N;

      // Key warm upper-right studio light + gentle soft fill (authentic matte paper feel, never plastic!)
      vec3 keyDir  = normalize(vec3(0.36, 0.42, 0.85));
      vec3 fillDir = normalize(vec3(-0.45, -0.15, 0.72));
      vec3 viewDir = normalize(vec3(0.0, -0.45, 0.90));
      vec3 halfVec = normalize(keyDir + viewDir);

      float wrapKey = clamp((dot(N, keyDir) + 0.52) / 1.52, 0.0, 1.0);
      float fillDiff = max(dot(N, fillDir), 0.0) * 0.22;
      float specStrength = (uIsCover > 0.5) ? 0.02 : 0.032;
      float specPower = (uIsCover > 0.5) ? 14.0 : 12.0;
      float spec = pow(max(dot(N, halfVec), 0.0001), specPower) * specStrength;

      // Subtle shading inside deep curled fold pockets; keep hardcover tone uniform without temporary stains
      float foldPocket = (uIsCover > 0.5) ? 1.0 : (1.0 - vFoldShade * (isFront ? 0.08 : 0.14));
      float lightMin = (uIsCover > 0.5) ? 0.88 : 0.66;
      float lightMax = (uIsCover > 0.5) ? 1.02 : 1.03;
      float lighting = (mix(lightMin, lightMax, clamp(wrapKey * 0.84 + fillDiff, 0.0, 1.0)) * foldPocket) + spec;

      // Authentic center-spine gutter crease darkening (paper leaves only — zero sudden edge darkening on cover)
      if (uIsCover < 0.5) {
        float gutterAO = mix(0.70, 1.0, smoothstep(0.0, 0.15, vU));
        lighting *= gutterAO;
      }

      // Soft sweeping cast & contact shadows across resting paper stacks under turning sheet
      float castShadow = 1.0;
      if (uIsTurningActive > 0.5 && uIsCover < 0.5) {
        float q = (uDir > 0.5) ? clamp(uTurn, 0.0, 1.0) : clamp(1.0 - uTurn, 0.0, 1.0);
        float env = sin(q * PI);

        // Right-side page shadow
        if (uMode > 0.5 && uMode < 1.5) {
          float pSpread = clamp(uTurn, 0.0, 1.0);
          float reachR = mix(0.08, 0.96, clamp(pSpread * 1.45, 0.0, 1.0));
          float bandR = 1.0 - smoothstep(reachR * 0.34, reachR, vU);
          castShadow = 1.0 - bandR * env * (1.0 - pSpread * 0.72) * 0.44;
        }
        // Left-side page shadow (darkens progressively as turning sheet descends into destination stack)
        else if (uMode < 0.5) {
          float pSpread = clamp(uTurn, 0.0, 1.0);
          float reachL = mix(0.96, 0.08, clamp((pSpread - 0.12) * 1.32, 0.0, 1.0));
          float bandL = 1.0 - smoothstep(reachL * 0.34, reachL, vU);
          castShadow = 1.0 - bandL * env * clamp(pSpread * 1.25, 0.0, 1.0) * 0.44;
        }
      }

      // Subtle ivory rim definition along outer fore-edge
      float edgeBevel = (uIsCover < 0.5) ? mix(1.0, 0.91, smoothstep(0.985, 1.0, vU)) : 1.0;

      vec3 finalRGB = texColor.rgb * lighting * castShadow * edgeBevel;
      gl_FragColor = vec4(finalRGB, texColor.a);
    }
  `;

  // Curved Conforming Paper-Stack Shader (matches restingBow(u) identically -> zero hollow gaps!)
  const STACK_VS = `
    attribute vec3 aParam; // x = u (0..1), y = v (-0.5..+0.5 normalized), z = w (0 bottom .. 1 top)
    attribute vec3 aNormal;

    uniform mat4 uVP;
    uniform float uSide;       // -1.0 left stack, +1.0 right stack
    uniform float uPageW;
    uniform float uPageH;
    uniform float uGutterBow;
    uniform float uBowScale;
    uniform float uStackH;
    uniform mediump float uLeafCount;  // continuous leaf count in this stack

    varying vec3 vNormal;
    varying float vU;
    varying float vW;

    const float PI = 3.14159265359;

    float restingBow(float u) {
      return uGutterBow * uBowScale * sin(u * PI * 0.85) * (1.0 - 0.14 * u);
    }

    void main() {
      float u = aParam.x;
      float v = aParam.y;
      float w = aParam.z;

      // Bottom sheets flare out subtly farther than top sheet near outer edge (authentic deckle fan!)
      float fanOut = u * u * (1.0 - w) * 0.022 * min(1.0, uLeafCount / 3.0);
      float x = uSide * (u * uPageW + fanOut);
      float y = v * uPageH;
      float zTop = max(0.001, uStackH + restingBow(u));
      float z = mix(-0.005, zTop, w);

      vU = u;
      vW = w;

      vec3 nrm = aNormal;
      nrm.x *= uSide;
      vNormal = nrm;

      gl_Position = uVP * vec4(x, y, z, 1.0);
    }
  `;

  const STACK_FS = `
    precision mediump float;

    uniform mediump float uLeafCount;

    varying vec3 vNormal;
    varying float vU;
    varying float vW;

    void main() {
      vec3 N = normalize(vNormal);
      vec3 L = normalize(vec3(0.36, 0.42, 0.85));
      float diff = clamp((dot(N, L) + 0.56) / 1.56, 0.0, 1.0);

      // Crisp discrete sheet strata directly locked to the real accumulated leaf count!
      float leaves = max(1.0, uLeafCount);
      float phase = vW * leaves;
      float seam = fract(phase);
      // Warm cream page highlight in middle of each sheet, thin shadowed crease between sheets
      float sheetTone = smoothstep(0.0, 0.18, seam) * smoothstep(1.0, 0.82, seam);
      vec3 basePaper = mix(vec3(0.68, 0.64, 0.56), vec3(0.98, 0.96, 0.90), sheetTone);

      // Ambient occlusion deeper into the bottom cover & spine gutter
      float depthAO = mix(0.74, 1.0, smoothstep(0.0, 0.45, vW)) * mix(0.72, 1.0, smoothstep(0.0, 0.18, vU));

      gl_FragColor = vec4(basePaper * mix(0.68, 1.04, diff) * depthAO, 1.0);
    }
  `;

  const SOLID_VS = `
    attribute vec3 aPos;
    attribute vec3 aNormal;
    attribute vec2 aUV;

    uniform mat4 uVP;

    varying vec3 vNormal;
    varying vec2 vUV;
    varying vec2 vWorldXY;

    void main() {
      vNormal = aNormal;
      vUV = aUV;
      vWorldXY = aPos.xy;
      gl_Position = uVP * vec4(aPos, 1.0);
    }
  `;

  const SOLID_FS = `
    precision mediump float;

    uniform vec3 uColor;
    uniform float uAlpha;
    uniform float uStyle; // 0.0 board/spine, 2.0 dynamic desk shadow
    uniform vec4 uShadowBody;  // (minX, maxX, halfH, alpha)
    uniform vec4 uShadowCover; // (covMinX, covMaxX, feather, covAlpha)

    varying vec3 vNormal;
    varying vec2 vUV;
    varying vec2 vWorldXY;

    float sdBox2D(vec2 p, vec2 b) {
      vec2 d = abs(p) - b;
      return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    }

    void main() {
      if (uStyle > 1.5) {
        vec2 bodyCenter = vec2((uShadowBody.x + uShadowBody.y) * 0.5 - 0.022, -0.020);
        vec2 bodyHalf = vec2(max(0.01, (uShadowBody.y - uShadowBody.x) * 0.5 + 0.012), uShadowBody.z + 0.012);
        float dBody = sdBox2D(vWorldXY - bodyCenter, bodyHalf);
        float aBody = smoothstep(0.18, -0.02, dBody) * uShadowBody.w;

        float aCover = 0.0;
        if (uShadowCover.w > 0.002 && (uShadowCover.y - uShadowCover.x) > 0.01) {
          vec2 covCenter = vec2((uShadowCover.x + uShadowCover.y) * 0.5 - 0.020, -0.026);
          vec2 covHalf = vec2((uShadowCover.y - uShadowCover.x) * 0.5, uShadowBody.z + 0.010);
          float dCover = sdBox2D(vWorldXY - covCenter, covHalf);
          aCover = smoothstep(uShadowCover.z, -0.02, dCover) * uShadowCover.w;
        }

        float a = max(aBody, aCover);
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
        return;
      }

      vec3 N = normalize(vNormal);
      vec3 L = normalize(vec3(0.36, 0.42, 0.85));
      float diff = clamp((dot(N, L) + 0.55) / 1.55, 0.0, 1.0);
      gl_FragColor = vec4(uColor * mix(0.66, 1.06, diff), uAlpha);
    }
  `;

  // =========================================================================
  // WebGL Compiler & Resource Helpers
  // =========================================================================
  const createdBuffers = [];
  const createdTextures = [];
  const createdPrograms = [];

  function compileShader(type, source) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('Book shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function linkProgram(vsSrc, fsSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Book program link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    createdPrograms.push(prog);
    return prog;
  }

  const pageProg = linkProgram(PAGE_VS, PAGE_FS);
  const stackProg = linkProgram(STACK_VS, STACK_FS);
  const solidProg = linkProgram(SOLID_VS, SOLID_FS);
  if (!pageProg || !stackProg || !solidProg) {
    showFallback();
    return;
  }

  const pageLoc = {
    aUV: gl.getAttribLocation(pageProg, 'aUV'),
    uVP: gl.getUniformLocation(pageProg, 'uVP'),
    uPageW: gl.getUniformLocation(pageProg, 'uPageW'),
    uPageH: gl.getUniformLocation(pageProg, 'uPageH'),
    uGutterBow: gl.getUniformLocation(pageProg, 'uGutterBow'),
    uBowScale: gl.getUniformLocation(pageProg, 'uBowScale'),
    uStackLeftZ: gl.getUniformLocation(pageProg, 'uStackLeftZ'),
    uStackRightZ: gl.getUniformLocation(pageProg, 'uStackRightZ'),
    uStartZ: gl.getUniformLocation(pageProg, 'uStartZ'),
    uEndZ: gl.getUniformLocation(pageProg, 'uEndZ'),
    uTurn: gl.getUniformLocation(pageProg, 'uTurn'),
    uDir: gl.getUniformLocation(pageProg, 'uDir'),
    uCornerBias: gl.getUniformLocation(pageProg, 'uCornerBias'),
    uCurlAmp: gl.getUniformLocation(pageProg, 'uCurlAmp'),
    uIsCover: gl.getUniformLocation(pageProg, 'uIsCover'),
    uHoverPeel: gl.getUniformLocation(pageProg, 'uHoverPeel'),
    uMode: gl.getUniformLocation(pageProg, 'uMode'),
    uOutFlare: gl.getUniformLocation(pageProg, 'uOutFlare'),
    uFrontTex: gl.getUniformLocation(pageProg, 'uFrontTex'),
    uBackTex: gl.getUniformLocation(pageProg, 'uBackTex'),
    uIsTurningActive: gl.getUniformLocation(pageProg, 'uIsTurningActive'),
  };

  const stackLoc = {
    aParam: gl.getAttribLocation(stackProg, 'aParam'),
    aNormal: gl.getAttribLocation(stackProg, 'aNormal'),
    uVP: gl.getUniformLocation(stackProg, 'uVP'),
    uSide: gl.getUniformLocation(stackProg, 'uSide'),
    uPageW: gl.getUniformLocation(stackProg, 'uPageW'),
    uPageH: gl.getUniformLocation(stackProg, 'uPageH'),
    uGutterBow: gl.getUniformLocation(stackProg, 'uGutterBow'),
    uBowScale: gl.getUniformLocation(stackProg, 'uBowScale'),
    uStackH: gl.getUniformLocation(stackProg, 'uStackH'),
    uLeafCount: gl.getUniformLocation(stackProg, 'uLeafCount'),
  };

  const solidLoc = {
    aPos: gl.getAttribLocation(solidProg, 'aPos'),
    aNormal: gl.getAttribLocation(solidProg, 'aNormal'),
    aUV: gl.getAttribLocation(solidProg, 'aUV'),
    uVP: gl.getUniformLocation(solidProg, 'uVP'),
    uColor: gl.getUniformLocation(solidProg, 'uColor'),
    uAlpha: gl.getUniformLocation(solidProg, 'uAlpha'),
    uStyle: gl.getUniformLocation(solidProg, 'uStyle'),
    uShadowBody: gl.getUniformLocation(solidProg, 'uShadowBody'),
    uShadowCover: gl.getUniformLocation(solidProg, 'uShadowCover'),
  };

  // Safe attribute enabler across program switches (avoids orphaned enabled arrays or null VBO calls)
  const MAX_ATTRIBS = Math.max(4, gl.getParameter(gl.MAX_VERTEX_ATTRIBS) || 8);
  function setEnabledAttribs(activeMask) {
    for (let i = 0; i < MAX_ATTRIBS; i++) {
      if (activeMask.includes(i)) gl.enableVertexAttribArray(i);
      else gl.disableVertexAttribArray(i);
    }
  }

  // Reusable subdivided page mesh (static GPU buffer, deformed live via vertex shader)
  function createSubdividedPageMesh(cols, rows) {
    const uvs = new Float32Array((cols + 1) * (rows + 1) * 2);
    let p = 0;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      for (let c = 0; c <= cols; c++) {
        uvs[p++] = c / cols;
        uvs[p++] = v;
      }
    }

    const indices = new Uint16Array(cols * rows * 6);
    let q = 0;
    const stride = cols + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * stride + c;
        const i1 = i0 + 1;
        const i2 = i0 + stride + 1;
        const i3 = i0 + stride;
        indices[q++] = i0; indices[q++] = i1; indices[q++] = i2;
        indices[q++] = i0; indices[q++] = i2; indices[q++] = i3;
      }
    }

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    createdBuffers.push(vbo, ibo);
    return { vbo, ibo, count: indices.length };
  }

  // Reusable curved-block side-edge mesh for stacks (top edge conforms strictly to restingBow(u))
  function createCurvedStackMesh(segs) {
    const verts = [];
    const pushQuad = (u0, v0, w0, u1, v1, w1, u2, v2, w2, u3, v3, w3, nx, ny, nz) => {
      verts.push(
        u0, v0, w0, nx, ny, nz,
        u1, v1, w1, nx, ny, nz,
        u2, v2, w2, nx, ny, nz,
        u0, v0, w0, nx, ny, nz,
        u2, v2, w2, nx, ny, nz,
        u3, v3, w3, nx, ny, nz
      );
    };

    for (let i = 0; i < segs; i++) {
      const ua = i / segs;
      const ub = (i + 1) / segs;
      // Front tail edge (v = -0.5)
      pushQuad(ua, -0.5, 0, ub, -0.5, 0, ub, -0.5, 1, ua, -0.5, 1, 0, -1, 0);
      // Back head edge (v = +0.5)
      pushQuad(ub, 0.5, 0, ua, 0.5, 0, ua, 0.5, 1, ub, 0.5, 1, 0, 1, 0);
      // Curved top cap beneath the open page (blocks any view into empty gutter)
      pushQuad(ua, -0.5, 0.985, ub, -0.5, 0.985, ub, 0.5, 0.985, ua, 0.5, 0.985, 0, 0, 1);
    }
    // Outer fore-edge (u = 1) with vertical subdivision for crisp deckle flare
    const wSteps = 6;
    for (let j = 0; j < wSteps; j++) {
      const wa = j / wSteps;
      const wb = (j + 1) / wSteps;
      pushQuad(1, -0.5, wa, 1, 0.5, wa, 1, 0.5, wb, 1, -0.5, wb, 1, 0, 0);
    }
    // Spine edge (u = 0)
    pushQuad(0, 0.5, 0, 0, -0.5, 0, 0, -0.5, 1, 0, 0.5, 1, -1, 0, 0);

    const data = new Float32Array(verts);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    createdBuffers.push(vbo);
    return { vbo, count: data.length / 6 };
  }

  function createStaticBox(x0, x1, y0, y1, z0, z1) {
    const verts = [];
    const pushQuad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz) => {
      verts.push(
        ax, ay, az, nx, ny, nz, 0, 0,
        bx, by, bz, nx, ny, nz, 1, 0,
        cx, cy, cz, nx, ny, nz, 1, 1,
        ax, ay, az, nx, ny, nz, 0, 0,
        cx, cy, cz, nx, ny, nz, 1, 1,
        dx, dy, dz, nx, ny, nz, 0, 1
      );
    };
    pushQuad(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1);
    pushQuad(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1);
    pushQuad(x1, y0, z0, x1, y1, z0, x1, y1, z1, x1, y0, z1, 1, 0, 0);
    pushQuad(x0, y1, z0, x0, y0, z0, x0, y0, z1, x0, y1, z1, -1, 0, 0);
    pushQuad(x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1, 0, 1, 0);
    pushQuad(x1, y0, z0, x0, y0, z0, x0, y0, z1, x1, y0, z1, 0, -1, 0);

    const data = new Float32Array(verts);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    createdBuffers.push(vbo);
    return { vbo, count: 36 };
  }

  function createDeskQuad(x0, x1, y0, y1, z) {
    const data = new Float32Array([
      x0, y0, z, 0, 0, 1, 0, 0,
      x1, y0, z, 0, 0, 1, 1, 0,
      x1, y1, z, 0, 0, 1, 1, 1,
      x0, y0, z, 0, 0, 1, 0, 0,
      x1, y1, z, 0, 0, 1, 1, 1,
      x0, y1, z, 0, 0, 1, 0, 1,
    ]);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    createdBuffers.push(vbo);
    return { vbo, count: 6 };
  }

  const pageMesh = createSubdividedPageMesh(MESH_COLS, MESH_ROWS);
  const stackMesh = createCurvedStackMesh(STACK_SEGS);
  const leftBoard = createStaticBox(-(PAGE_W + BOARD_PAD), -0.008, -PAGE_H * 0.5 - BOARD_PAD, PAGE_H * 0.5 + BOARD_PAD, -BOARD_THICK - 0.005, -0.005);
  const rightBoard = createStaticBox(0.008, PAGE_W + BOARD_PAD, -PAGE_H * 0.5 - BOARD_PAD, PAGE_H * 0.5 + BOARD_PAD, -BOARD_THICK - 0.005, -0.005);
  const spineBridge = createStaticBox(-0.026, 0.026, -PAGE_H * 0.5 - BOARD_PAD, PAGE_H * 0.5 + BOARD_PAD, -BOARD_THICK - 0.008, -0.005);
  const deskShadow = createDeskQuad(-PAGE_W * 1.38, PAGE_W * 1.38, -PAGE_H * 0.72, PAGE_H * 0.72, -BOARD_THICK - 0.016);

  // =========================================================================
  // Power-Of-Two Procedural Texture Atlas (Preserves All Content + Clean Fonts)
  // =========================================================================
  const anisoExt =
    gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
    gl.getExtension('MOZ_EXT_texture_filter_anisotropic');
  const maxAniso = anisoExt && ANISO_CAP > 0 ? Math.min(ANISO_CAP, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;

  // Single reusable scratch canvas avoids allocating 16 temporary offscreen canvas elements
  const scratchCanvas = document.createElement('canvas');
  scratchCanvas.width = TEX_W;
  scratchCanvas.height = TEX_H;
  const scratchCtx = scratchCanvas.getContext('2d');

  let loadedLogoImg = null;

  function drawPhishoraLogo(c, cx, cy, size, alpha) {
    c.save();
    c.globalAlpha = alpha;
    if (loadedLogoImg) {
      const h = size;
      const w = h * (loadedLogoImg.naturalWidth / Math.max(1, loadedLogoImg.naturalHeight));
      c.drawImage(loadedLogoImg, cx - w * 0.5, cy - h * 0.5, w, h);
      c.restore();
      return;
    }

    const s = size * 0.48;
    c.translate(cx, cy);
    c.beginPath();
    c.moveTo(0, -s * 1.05);
    c.lineTo(s * 0.86, -s * 0.72);
    c.lineTo(s * 0.86, -s * 0.05);
    c.bezierCurveTo(s * 0.86, s * 0.58, s * 0.44, s * 0.92, 0, s * 1.12);
    c.bezierCurveTo(-s * 0.44, s * 0.92, -s * 0.86, s * 0.58, -s * 0.86, -s * 0.05);
    c.lineTo(-s * 0.86, -s * 0.72);
    c.closePath();
    c.strokeStyle = '#ffffff';
    c.lineWidth = s * 0.14;
    c.lineJoin = 'round';
    c.stroke();

    const grad = c.createLinearGradient(-s * 0.5, -s * 0.5, s * 0.5, s * 0.5);
    grad.addColorStop(0, '#0284c7');
    grad.addColorStop(0.5, '#06b6d4');
    grad.addColorStop(1, '#2563eb');
    c.beginPath();
    c.arc(0, -s * 0.02, s * 0.44, -Math.PI * 0.75, Math.PI * 0.82);
    c.strokeStyle = grad;
    c.lineWidth = s * 0.17;
    c.lineCap = 'round';
    c.stroke();

    c.beginPath();
    c.arc(0, -s * 0.02, s * 0.18, 0, Math.PI * 2);
    c.fillStyle = '#06e0ff';
    c.fill();
    c.restore();
  }

  function wrapLines(c, text, maxWidth) {
    const words = text.split(' ');
    const lines = [];
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const test = line ? line + ' ' + words[i] : words[i];
      if (c.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = words[i];
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function fillPaper(c, w, h) {
    c.fillStyle = '#faf6ec';
    c.fillRect(0, 0, w, h);
    const vg = c.createRadialGradient(w * 0.5, h * 0.48, w * 0.25, w * 0.5, h * 0.5, w * 0.85);
    vg.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
    vg.addColorStop(1, 'rgba(178, 162, 130, 0.16)');
    c.fillStyle = vg;
    c.fillRect(0, 0, w, h);
  }

  function fillHardcover(c, w, h, isFront) {
    const bg = c.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0d2417');
    bg.addColorStop(0.55, '#07140c');
    bg.addColorStop(1, '#030905');
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);

    const glow = c.createRadialGradient(w * 0.5, h * 0.38, w * 0.04, w * 0.5, h * 0.38, w * 0.55);
    glow.addColorStop(0, 'rgba(32, 232, 108, 0.18)');
    glow.addColorStop(1, 'rgba(32, 232, 108, 0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, w, h);

    const padX = Math.round(w * 0.075);
    const padY = Math.round(h * 0.055);
    const spinePad = Math.round(w * 0.032);
    const fx = isFront ? padX + spinePad : padX;
    const fw = w - padX * 2 - spinePad;
    c.strokeStyle = 'rgba(32, 232, 108, 0.42)';
    c.lineWidth = Math.max(2, Math.round(w * 0.003));
    c.strokeRect(fx, padY, fw, h - padY * 2);

    const ins = Math.round(w * 0.016);
    c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    c.lineWidth = 1;
    c.strokeRect(fx + ins, padY + ins, fw - ins * 2, h - (padY + ins) * 2);

    if (isFront) {
      c.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(w * 0.055, 0);
      c.lineTo(w * 0.055, h);
      c.stroke();
    }
  }

  function renderFaceCanvas(key) {
    scratchCanvas.width = TEX_W;
    scratchCanvas.height = TEX_H;
    const c = scratchCtx;
    c.setTransform(TEX_W / LOGICAL_W, 0, 0, TEX_H / LOGICAL_H, 0, 0);
    const w = LOGICAL_W;
    const h = LOGICAL_H;
    const meta = faceMeta.get(key) || {};
    const fontDisplay = '"Sora", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const fontBody = '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const fontSerif = '"Instrument Serif", Georgia, serif';

    if (key === 'cover-front') {
      fillHardcover(c, w, h, true);
      drawPhishoraLogo(c, w * 0.515, h * 0.30, w * 0.18, 1.0);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#20e86c';
      c.font = `600 ${Math.round(w * 0.08)}px ${fontDisplay}`;
      c.fillText('PHISHORA', w * 0.515, h * 0.45);

      const ruleW = w * 0.22;
      const rg = c.createLinearGradient(w * 0.515 - ruleW * 0.5, 0, w * 0.515 + ruleW * 0.5, 0);
      rg.addColorStop(0, 'rgba(255,255,255,0)');
      rg.addColorStop(0.5, 'rgba(255,255,255,0.78)');
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = rg;
      c.fillRect(w * 0.515 - ruleW * 0.5, h * 0.515, ruleW, 3);

      c.fillStyle = '#ffffff';
      c.font = `600 ${Math.round(w * 0.095)}px ${fontDisplay}`;
      c.fillText('About', w * 0.515, h * 0.61);
      c.fillStyle = 'rgba(255,255,255,0.76)';
      c.font = `italic 400 ${Math.round(w * 0.072)}px ${fontSerif}`;
      c.fillText('&', w * 0.515, h * 0.685);
      c.fillStyle = '#ffffff';
      c.font = `600 ${Math.round(w * 0.095)}px ${fontDisplay}`;
      c.fillText('FAQs', w * 0.515, h * 0.76);
      return scratchCanvas;
    }

    if (key === 'cover-back') {
      fillHardcover(c, w, h, false);
      drawPhishoraLogo(c, w * 0.485, h * 0.44, w * 0.16, 0.72);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#20e86c';
      c.font = `600 ${Math.round(w * 0.07)}px ${fontDisplay}`;
      c.fillText('PHISHORA', w * 0.485, h * 0.57);
      return scratchCanvas;
    }

    if (key === 'inside-front' || key === 'inside-back') {
      fillHardcover(c, w, h, key === 'inside-back');
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      if (key === 'inside-front') {
        drawPhishoraLogo(c, w * 0.5, h * 0.45, w * 0.14, 0.58);
        c.fillStyle = 'rgba(32, 232, 108, 0.72)';
        c.font = `600 ${Math.round(w * 0.036)}px ${fontDisplay}`;
        c.fillText('PHISHORA', w * 0.5, h * 0.56);
      } else {
        c.fillStyle = 'rgba(32, 232, 108, 0.72)';
        c.font = `600 ${Math.round(w * 0.036)}px ${fontDisplay}`;
        c.fillText('STAY PROTECTED', w * 0.5, h * 0.5);
      }
      return scratchCanvas;
    }

    fillPaper(c, w, h);

    if (meta.divider) {
      const lines = meta.divider.split('\n');
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#0b1410';
      const fs = Math.round(w * 0.118);
      const lineStep = fs * 1.12;
      c.font = `600 ${fs}px ${fontDisplay}`;
      const startY = h * 0.46 - ((lines.length - 1) * lineStep) * 0.5;
      lines.forEach((ln, idx) => c.fillText(ln, w * 0.5, startY + idx * lineStep));
      const lastCenterY = startY + (lines.length - 1) * lineStep;
      const ruleW = w * 0.16;
      const ruleH = Math.max(4, h * 0.006);
      c.fillStyle = '#15803d';
      c.fillRect(w * 0.5 - ruleW * 0.5, lastCenterY + fs * 0.76, ruleW, ruleH);
    } else {
      const padX = Math.round(w * 0.1);
      const maxTW = w - padX * 2;
      let cursorY = meta.isFaq ? h * 0.25 : h * 0.14;

      if (meta.label) {
        c.font = `500 ${Math.round(w * 0.03)}px ${fontBody}`;
        const lw = c.measureText(meta.label.toUpperCase()).width + w * 0.068;
        const lh = Math.round(w * 0.062);
        c.fillStyle = 'rgba(21, 128, 61, 0.11)';
        c.beginPath();
        c.roundRect ? c.roundRect(padX, cursorY, lw, lh, lh * 0.5) : c.rect(padX, cursorY, lw, lh);
        c.fill();
        c.fillStyle = '#15803d';
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillText(meta.label.toUpperCase(), padX + w * 0.034, cursorY + lh * 0.52);
        cursorY += lh + h * 0.045;
      }

      if (meta.heading) {
        const hFs = Math.round(w * (meta.isFaq ? 0.056 : 0.064));
        c.font = `600 ${hFs}px ${fontDisplay}`;
        c.fillStyle = '#0b1410';
        c.textAlign = 'left';
        c.textBaseline = 'top';
        const hLines = wrapLines(c, meta.heading, maxTW);
        hLines.forEach((ln) => {
          c.fillText(ln, padX, cursorY);
          cursorY += hFs * 1.28;
        });

        c.save();
        c.strokeStyle = meta.isFaq ? 'rgba(21, 128, 61, 0.28)' : 'rgba(15, 23, 18, 0.18)';
        c.lineWidth = Math.max(2, Math.round(w * 0.003));
        c.setLineDash([10, 8]);
        c.beginPath();
        c.moveTo(padX, cursorY + h * 0.015);
        c.lineTo(w - padX, cursorY + h * 0.015);
        c.stroke();
        c.restore();
        cursorY += h * 0.052;
      }

      if (meta.text) {
        const bFs = Math.round(w * 0.043);
        c.font = `400 ${bFs}px ${fontBody}`;
        c.fillStyle = '#24332a';
        c.textAlign = 'left';
        c.textBaseline = 'top';
        const bLines = wrapLines(c, meta.text, maxTW);
        bLines.forEach((ln) => {
          c.fillText(ln, padX, cursorY);
          cursorY += bFs * 1.66;
        });
      }
    }

    if (meta.num) {
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = 'rgba(15, 23, 18, 0.44)';
      c.font = `500 ${Math.round(w * 0.032)}px ${fontBody}`;
      c.fillText(meta.num, w * 0.5, h * 0.925);
    }

    return scratchCanvas;
  }

  const textures = new Map();

  // Cream warm sheet texture for discrete stacked layer rims underneath active page
  function buildPaperEdgeTexture() {
    const oc = document.createElement('canvas');
    oc.width = 64;
    oc.height = 64;
    const c = oc.getContext('2d');
    const g = c.createLinearGradient(0, 0, 64, 0);
    g.addColorStop(0, '#ded6c3');
    g.addColorStop(0.65, '#f2ecdc');
    g.addColorStop(1, '#faf6ec');
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
    const tex = gl.createTexture();
    createdTextures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, oc);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.set('__edge-rim', tex);
  }

  function uploadTexture(key) {
    const oc = renderFaceCanvas(key);
    let tex = textures.get(key);
    if (!tex) {
      tex = gl.createTexture();
      createdTextures.push(tex);
      textures.set(key, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, oc);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (anisoExt && maxAniso > 0) {
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
  }

  function ensureTexture(key) {
    if (!key || textures.has(key)) return textures.get(key);
    uploadTexture(key);
    return textures.get(key);
  }

  const faceKeys = Array.from(faceMeta.keys());
  buildPaperEdgeTexture();
  // Upload ONLY initial cover texture synchronously on boot (~94% less initial texture work & VRAM)
  uploadTexture('cover-front');

  let prewarmStarted = false;
  let prewarmTimer = 0;
  function startPrewarmTextures() {
    if (prewarmStarted) return;
    prewarmStarted = true;
    const queue = faceKeys.filter((k) => !textures.has(k));
    let qi = 0;
    function stepPrewarm() {
      const end = Math.min(queue.length, qi + 2);
      for (; qi < end; qi++) {
        if (!textures.has(queue[qi])) uploadTexture(queue[qi]);
      }
      if (qi < queue.length) {
        prewarmTimer = window.setTimeout(stepPrewarm, 24);
      }
    }
    stepPrewarm();
  }

  if (location.protocol === 'http:' || location.protocol === 'https:') {
    const img = new Image();
    img.onload = () => {
      loadedLogoImg = img;
      for (const k of ['cover-front', 'cover-back', 'inside-front']) {
        if (textures.has(k)) uploadTexture(k);
      }
      drawScene();
    };
    img.src = 'assets/phishora-logo.png';
  }

  // Non-blocking staggered font refresh ONLY for textures already uploaded
  let fontTimer = 0;
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      const builtKeys = Array.from(textures.keys()).filter((k) => k !== '__edge-rim');
      let i = 0;
      function rebuildBatch() {
        const end = Math.min(builtKeys.length, i + 4);
        for (; i < end; i++) uploadTexture(builtKeys[i]);
        drawScene();
        if (i < builtKeys.length) {
          fontTimer = window.setTimeout(rebuildBatch, 18);
        }
      }
      rebuildBatch();
    });
  }

  // =========================================================================
  // Camera, Spring State & Book Physics Controller
  // =========================================================================
  const projMat = mat4Create();
  const viewMat = mat4Create();
  const vpMat = mat4Create();

  let canvasCssW = 800;
  let canvasCssH = 500;
  let canvasRectLeft = 0;
  let canvasRectTop = 0;
  let isPortraitMode = false;
  let lastVw = 0;
  let lastVh = 0;
  let activeDprScale = 1.0;
  let slowFrameStreak = 0;
  let isBookVisible = true;
  let needsRedraw = false;

  // Physical book state
  let spreadIndex = 0;
  let portraitStepIdx = 0;
  let turningLeaf = 0;
  let isTurning = false;
  let isDragging = false;
  let turnP = 0;        // 0 = resting on right stack, 1 = resting on left stack
  let turnVel = 0;
  let targetP = 0;
  let turnDir = 1;      // +1 forward (right -> left), -1 backward (left -> right)
  let cornerBias = -0.35;
  let curlAmp = 0;
  let pendingSteps = 0;

  // True geometric center of the visible page + outer hardcover trim in portrait mode
  const PORTRAIT_CENTER_X = SPREAD_HALF + BOARD_PAD * 0.5;

  // Portrait spring camera X pan + turn camera endpoint interpolation (eliminates all portrait snaps!)
  let camX = PORTRAIT_CENTER_X;
  let camTargetX = PORTRAIT_CENTER_X;
  let camVelX = 0;
  let isCamGliding = false;
  let turnCamFromX = PORTRAIT_CENTER_X;
  let turnCamToX = PORTRAIT_CENTER_X;

  // Subtle hover corner peel spring
  let hoverPeel = 0;
  let targetHoverPeel = 0;

  let rafId = 0;
  let lastTs = 0;
  let hasAutoOpened = false;
  let autoOpenTimer = 0;
  let wheelLock = false;
  let resizeTimer = 0;

  // Pointer drag state
  let activePointerId = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTime = 0;
  let dragMoved = false;
  let dragDecided = false;
  let dragMode = 'flip'; // 'flip' | 'pan'
  let dragPanStartCamX = 0;

  function computePortraitRestingX(stepIdx) {
    const step = PORTRAIT_STEPS[stepIdx];
    return step.side === 'left' ? -PORTRAIT_CENTER_X : PORTRAIT_CENTER_X;
  }

  function computeSpreadCamX(effectiveSpread) {
    if (effectiveSpread <= 1) {
      return SPREAD_HALF * (1 - effectiveSpread);
    }
    if (effectiveSpread >= LEAVES.length - 1) {
      return -SPREAD_HALF * (effectiveSpread - (LEAVES.length - 1));
    }
    return 0;
  }

  function updateIndicator() {
    if (!indicatorEl) return;
    if (isPortraitMode) {
      indicatorEl.textContent = PORTRAIT_STEPS[portraitStepIdx].label;
      if (prevBtn) prevBtn.disabled = portraitStepIdx <= 0;
      if (nextBtn) nextBtn.disabled = portraitStepIdx >= PORTRAIT_STEPS.length - 1;
    } else {
      if (spreadIndex === 0) indicatorEl.textContent = 'Cover';
      else if (spreadIndex === LEAVES.length) indicatorEl.textContent = 'Back';
      else if (spreadIndex === 1) indicatorEl.textContent = '01 / 12';
      else if (spreadIndex === LEAVES.length - 1) indicatorEl.textContent = '12 / 12';
      else {
        const l = String((spreadIndex - 1) * 2).padStart(2, '0');
        const r = String((spreadIndex - 1) * 2 + 1).padStart(2, '0');
        indicatorEl.textContent = `${l}–${r} / 12`;
      }
      if (prevBtn) prevBtn.disabled = spreadIndex <= 0;
      if (nextBtn) nextBtn.disabled = spreadIndex >= LEAVES.length;
    }
  }

  // Stable camera framing: viewing distance, elevation, vertical target & scale stay constant during flips
  function updateCamera(effectiveSpread) {
    const aspect = Math.max(0.45, canvasCssW / Math.max(1, canvasCssH));
    const fovDeg = 33;
    const fovRad = (fovDeg * Math.PI) / 180;
    const tanHalfY = Math.tan(fovRad * 0.5);
    const tanHalfX = tanHalfY * aspect;

    let focusX = camX;
    let visibleW = PAGE_W * 2.34;
    let visibleH = PAGE_H * 1.72;
    const focusY = 0.08;

    if (isPortraitMode) {
      if (isTurning || (isDragging && dragMode === 'flip')) {
        const q = turnDir > 0 ? turnP : 1 - turnP;
        const s = q * q * (3 - 2 * q);
        focusX = turnCamFromX + (turnCamToX - turnCamFromX) * s;
      } else {
        focusX = camX;
      }
      visibleW = PAGE_W * 1.42;
      visibleH = PAGE_H * 1.66;
    } else {
      focusX = computeSpreadCamX(effectiveSpread);
    }

    const distForW = (visibleW * 0.5) / tanHalfX;
    const distForH = (visibleH * 0.5) / tanHalfY;
    const dist = Math.max(distForW, distForH) + MAX_STACK_H + 0.16;

    // Constant reading elevation (~27° desktop / ~21° portrait) — zero pullback or zoom-out during flips
    const camElevAngle = isPortraitMode ? 0.36 : 0.47;
    const eyeX = focusX;
    const eyeY = focusY - Math.sin(camElevAngle) * dist;
    const eyeZ = Math.cos(camElevAngle) * dist;

    mat4Perspective(projMat, fovRad, aspect, 0.2, 24.0);
    mat4LookAt(viewMat, eyeX, eyeY, eyeZ, focusX, focusY, 0.04, 0, 1, 0);
    mat4Multiply(vpMat, projMat, viewMat);
  }

  function drawSolidMesh(bufObj, r, g, b, alpha, style) {
    gl.bindBuffer(gl.ARRAY_BUFFER, bufObj.vbo);
    gl.vertexAttribPointer(solidLoc.aPos, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(solidLoc.aNormal, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribPointer(solidLoc.aUV, 2, gl.FLOAT, false, 32, 24);
    gl.uniform3f(solidLoc.uColor, r, g, b);
    gl.uniform1f(solidLoc.uAlpha, alpha);
    gl.uniform1f(solidLoc.uStyle, style);
    gl.drawArrays(gl.TRIANGLES, 0, bufObj.count);
  }

  function drawStackBlock(side, stackH, leafCount, bowScale) {
    if (stackH < 0.002) return;
    gl.uniform1f(stackLoc.uSide, side);
    gl.uniform1f(stackLoc.uStackH, stackH);
    gl.uniform1f(stackLoc.uLeafCount, leafCount);
    gl.uniform1f(stackLoc.uBowScale, bowScale);
    gl.drawArrays(gl.TRIANGLES, 0, stackMesh.count);
  }

  function drawPagePass(mode, frontKey, backKey, stackLeftZ, stackRightZ, startZ, endZ, pVal, turningActive, isCover, bowScale, outFlare, hoverOffset) {
    gl.uniform1f(pageLoc.uMode, mode);
    gl.uniform1f(pageLoc.uStackLeftZ, stackLeftZ);
    gl.uniform1f(pageLoc.uStackRightZ, stackRightZ);
    gl.uniform1f(pageLoc.uStartZ, startZ);
    gl.uniform1f(pageLoc.uEndZ, endZ);
    gl.uniform1f(pageLoc.uTurn, pVal);
    gl.uniform1f(pageLoc.uDir, turnDir);
    gl.uniform1f(pageLoc.uIsTurningActive, turningActive ? 1.0 : 0.0);
    gl.uniform1f(pageLoc.uIsCover, isCover ? 1.0 : 0.0);
    gl.uniform1f(pageLoc.uBowScale, bowScale);
    gl.uniform1f(pageLoc.uOutFlare, outFlare);
    gl.uniform1f(pageLoc.uHoverPeel, hoverOffset);

    const texFront = mode < 0.5 ? (textures.get('__edge-rim') || ensureTexture('cover-front')) : ensureTexture(frontKey);
    const texBack = (mode > 0.5 && mode < 1.5) ? (textures.get('__edge-rim') || ensureTexture('cover-front')) : ensureTexture(backKey);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texFront);
    gl.uniform1i(pageLoc.uFrontTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texBack);
    gl.uniform1i(pageLoc.uBackTex, 1);

    gl.drawElements(gl.TRIANGLES, pageMesh.count, gl.UNSIGNED_SHORT, 0);
  }

  function drawScene() {
    if (!isBookVisible) {
      needsRedraw = true;
      return;
    }
    needsRedraw = false;
    const activeTurn = isTurning || (isDragging && dragMode === 'flip');
    const effectiveSpread = activeTurn ? turningLeaf + turnP : spreadIndex;

    // Smooth open gutter bow (flat when completely closed at Cover/Back, curved when open)
    const openLeftWeight = Math.min(1, Math.max(0, effectiveSpread));
    const openRightWeight = Math.min(1, Math.max(0, LEAVES.length - effectiveSpread));
    const bowScale = Math.min(openLeftWeight, openRightWeight);

    // Authentic hardcover paper accounting (ZERO settle pop!):
    // Front cover (Leaf 0) and back cover (Leaf 7) sit flush atop boards; only Leaves 1..6 build ivory stacks!
    const rawLeft = activeTurn ? turningLeaf : spreadIndex;
    const rawRight = activeTurn ? Math.max(0, LEAVES.length - 1 - turningLeaf) : Math.max(0, LEAVES.length - spreadIndex);
    const leftPapers = Math.max(0, Math.min(6, rawLeft - 1));
    const rightPapers = Math.max(0, Math.min(6, rawRight - 1));
    const leftZ = leftPapers > 0 ? BASE_BOARD_GAP + leftPapers * LEAF_H : COVER_REST_Z;
    const rightZ = rightPapers > 0 ? BASE_BOARD_GAP + rightPapers * LEAF_H : COVER_REST_Z;
    const leftAfterZ = Math.min(6, Math.max(0, rawLeft)) > 0 ? BASE_BOARD_GAP + Math.min(6, Math.max(0, rawLeft)) * LEAF_H : COVER_REST_Z;
    const rightAfterZ = Math.min(6, Math.max(0, rawRight)) > 0 ? BASE_BOARD_GAP + Math.min(6, Math.max(0, rawRight)) * LEAF_H : COVER_REST_Z;

    updateCamera(effectiveSpread);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // 1. Solid hardcover boards, dark cloth spine, and physically synchronized desk shadow
    gl.useProgram(solidProg);
    setEnabledAttribs([solidLoc.aPos, solidLoc.aNormal, solidLoc.aUV]);
    gl.uniformMatrix4fv(solidLoc.uVP, false, vpMat);

    const boardOutW = PAGE_W + BOARD_PAD;
    const bookHalfH = PAGE_H * 0.5 + BOARD_PAD;
    const baseShadowAlpha = isConstrained ? 0.28 : 0.34;
    let bodyMinX = -boardOutW;
    let bodyMaxX = boardOutW;
    let covMinX = 0.0;
    let covMaxX = 0.0;
    let covFeather = 0.18;
    let covAlpha = 0.0;

    if (effectiveSpread <= 0.0005) {
      // Closed front cover sits strictly on right [0, +boardOutW] — zero shadow protruding left
      bodyMinX = 0.0;
      bodyMaxX = boardOutW;
    } else if (effectiveSpread < 1.0) {
      // Front cover rotating (alpha: 0 closed right -> PI open left): shadow tracks live cover angle
      bodyMinX = 0.0;
      bodyMaxX = boardOutW;
      const alpha = Math.PI * effectiveSpread;
      const sinA = Math.sin(alpha);
      const cosA = Math.cos(alpha);
      const projectedTip = boardOutW * cosA - boardOutW * 0.32 * sinA;
      covMinX = Math.min(-0.22 * sinA, projectedTip);
      covMaxX = Math.max(0.02, boardOutW * cosA) - 0.10 * sinA;
      if (covMaxX <= covMinX + 0.02) covMaxX = covMinX + 0.04;
      covFeather = 0.18 + 0.09 * sinA;
      const settleRamp = Math.min(1.0, effectiveSpread * 6.0);
      covAlpha = baseShadowAlpha * (1.0 - 0.34 * sinA) * settleRamp;
    } else if (effectiveSpread >= LEAVES.length - 0.0005) {
      // Closed back cover sits strictly on left [-boardOutW, 0] — zero shadow protruding right
      bodyMinX = -boardOutW;
      bodyMaxX = 0.0;
    } else if (effectiveSpread > LEAVES.length - 1.0) {
      // Back cover rotating (beta: 0 open right -> PI closed left): shadow tracks live cover angle
      bodyMinX = -boardOutW;
      bodyMaxX = 0.0;
      const qBack = LEAVES.length - effectiveSpread; // 1 = open right, 0 = closed left
      const beta = Math.PI * (1.0 - qBack);
      const sinB = Math.sin(beta);
      const cosB = Math.cos(beta);
      const projectedTip = boardOutW * cosB - boardOutW * 0.24 * sinB;
      covMaxX = Math.max(0.0, projectedTip);
      covMinX = Math.min(-0.02, boardOutW * cosB) - 0.10 * sinB;
      if (covMaxX <= covMinX + 0.02) covMaxX = covMinX + 0.04;
      covFeather = 0.18 + 0.09 * sinB;
      const openRamp = Math.min(1.0, qBack * 6.0);
      covAlpha = baseShadowAlpha * (1.0 - 0.34 * sinB) * openRamp;
    }

    gl.uniform4f(solidLoc.uShadowBody, bodyMinX, bodyMaxX, bookHalfH, baseShadowAlpha);
    gl.uniform4f(solidLoc.uShadowCover, covMinX, covMaxX, covFeather, covAlpha);

    gl.depthMask(false);
    drawSolidMesh(deskShadow, 0, 0, 0, baseShadowAlpha, 2.0);
    gl.depthMask(true);

    // Draw resting left/right outer boards only when that cover side is actually down on the desk
    const leftBoardAlpha = effectiveSpread >= 1.0
      ? 1.0
      : effectiveSpread > 0.90
        ? (effectiveSpread - 0.90) / 0.10
        : 0.0;
    const rightBoardAlpha = effectiveSpread <= LEAVES.length - 1.0
      ? 1.0
      : effectiveSpread < LEAVES.length - 0.90
        ? (LEAVES.length - 0.90 - effectiveSpread) / 0.10
        : 0.0;
    const spineOpenAlpha = effectiveSpread <= 0.12
      ? 0.0
      : effectiveSpread >= LEAVES.length - 0.12
        ? 0.0
        : Math.min(1.0, (effectiveSpread - 0.12) / 0.45, (LEAVES.length - 0.12 - effectiveSpread) / 0.45);

    if (leftBoardAlpha > 0.005) {
      drawSolidMesh(leftBoard, 0.022, 0.062, 0.036, leftBoardAlpha, 0.0);
    }
    if (rightBoardAlpha > 0.005) {
      drawSolidMesh(rightBoard, 0.022, 0.062, 0.036, rightBoardAlpha, 0.0);
    }
    if (spineOpenAlpha > 0.005) {
      drawSolidMesh(spineBridge, 0.016, 0.048, 0.028, spineOpenAlpha, 0.0);
    }

    // 2. Curved 3D left & right paper-stack blocks (only drawn when paper leaves sit on that side)
    gl.useProgram(stackProg);
    setEnabledAttribs([stackLoc.aParam, stackLoc.aNormal]);
    gl.bindBuffer(gl.ARRAY_BUFFER, stackMesh.vbo);
    gl.vertexAttribPointer(stackLoc.aParam, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(stackLoc.aNormal, 3, gl.FLOAT, false, 24, 12);
    gl.uniformMatrix4fv(stackLoc.uVP, false, vpMat);
    gl.uniform1f(stackLoc.uPageW, PAGE_W);
    gl.uniform1f(stackLoc.uPageH, PAGE_H);
    gl.uniform1f(stackLoc.uGutterBow, GUTTER_BOW);

    if (leftPapers > 0) drawStackBlock(-1.0, leftZ, leftPapers, bowScale);
    if (rightPapers > 0) drawStackBlock(1.0, rightZ, rightPapers, bowScale);

    // 3. Curved pages + protruding stacked rim edges + animated flexible turning leaf
    gl.useProgram(pageProg);
    setEnabledAttribs([pageLoc.aUV]);
    gl.bindBuffer(gl.ARRAY_BUFFER, pageMesh.vbo);
    gl.vertexAttribPointer(pageLoc.aUV, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pageMesh.ibo);

    gl.uniformMatrix4fv(pageLoc.uVP, false, vpMat);
    gl.uniform1f(pageLoc.uPageW, PAGE_W);
    gl.uniform1f(pageLoc.uPageH, PAGE_H);
    gl.uniform1f(pageLoc.uGutterBow, GUTTER_BOW);
    gl.uniform1f(pageLoc.uCornerBias, cornerBias);
    gl.uniform1f(pageLoc.uCurlAmp, curlAmp);

    // Discrete protruding underlying sheet edges behind active pages (tier-capped for fill rate)
    const rimLeftLayers = Math.min(RIM_CAP, Math.max(0, leftPapers - 1));
    for (let i = 1; i <= rimLeftLayers; i++) {
      drawPagePass(
        0.0, '__edge-rim', '__edge-rim',
        Math.max(0.002, leftZ - i * 0.0055), rightZ,
        leftZ, rightZ, 0, false, false, bowScale, i * 0.0058, 0
      );
    }
    const rimRightLayers = Math.min(RIM_CAP, Math.max(0, rightPapers - 1));
    for (let i = 1; i <= rimRightLayers; i++) {
      drawPagePass(
        1.0, '__edge-rim', '__edge-rim',
        leftZ, Math.max(0.002, rightZ - i * 0.0055),
        leftZ, rightZ, 0, false, false, bowScale, i * 0.0058, 0
      );
    }

    if (activeTurn) {
      const leaf = LEAVES[turningLeaf];
      const leftLeaf = turningLeaf > 0 ? LEAVES[turningLeaf - 1] : null;
      const rightLeaf = turningLeaf + 1 < LEAVES.length ? LEAVES[turningLeaf + 1] : null;

      if (leftLeaf) {
        drawPagePass(
          0.0, 'p1', leftLeaf.back,
          leftZ, rightZ, leftZ, rightZ, turnP, true, leftLeaf.isCover, bowScale, 0, 0
        );
      }
      if (rightLeaf) {
        drawPagePass(
          1.0, rightLeaf.front, 'p2',
          leftZ, rightZ, leftZ, rightZ, turnP, true, rightLeaf.isCover, bowScale, 0, 0
        );
      }

      // Exact landing heights match resting stack heights cleanly (zero settle pop!)
      const leafStartZ = turnDir > 0 ? (leaf.isCover ? rightZ + 0.002 : rightAfterZ) : (leaf.isCover ? leftZ + 0.002 : leftAfterZ);
      const leafEndZ = turnDir > 0 ? (leaf.isCover ? leftZ + 0.002 : leftAfterZ) : (leaf.isCover ? rightZ + 0.002 : rightAfterZ);
      drawPagePass(
        2.0, leaf.front, leaf.back,
        leftZ, rightZ, leafStartZ, leafEndZ, turnP, true, leaf.isCover, bowScale, 0, 0
      );
    } else {
      if (spreadIndex > 0) {
        const leftLeaf = LEAVES[spreadIndex - 1];
        drawPagePass(
          0.0, 'p1', leftLeaf.back,
          leftLeaf.isCover ? leftZ + 0.002 : leftZ, rightZ, leftZ, rightZ, 0, false, leftLeaf.isCover, bowScale, 0, hoverPeel
        );
      }
      if (spreadIndex < LEAVES.length) {
        const rightLeaf = LEAVES[spreadIndex];
        drawPagePass(
          1.0, rightLeaf.front, 'p2',
          leftZ, rightLeaf.isCover ? rightZ + 0.002 : rightZ, leftZ, rightZ, 0, false, rightLeaf.isCover, bowScale, 0, hoverPeel
        );
      }
    }
  }

  // =========================================================================
  // Overdamped/Critically-Damped Spring Physics Loop (0% Idle CPU/GPU)
  // =========================================================================
  function stopLoop() {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
  }

  function startLoop() {
    if (rafId !== 0) return;
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function syncPortraitIndexToSpread() {
    if (!isPortraitMode) return;
    const match = PORTRAIT_STEPS.findIndex((s) => s.spread === spreadIndex);
    if (match >= 0 && PORTRAIT_STEPS[portraitStepIdx].spread !== spreadIndex) {
      portraitStepIdx = match;
    }
    camTargetX = computePortraitRestingX(portraitStepIdx);
  }

  function tick(ts) {
    if (lastTs === 0) lastTs = ts;
    const rawMs = ts - lastTs;
    const dt = Math.min(rawMs * 0.001, 0.033);
    lastTs = ts;
    let needsMore = false;

    // Runtime adaptive DPR scaler if sustained frame times exceed ~30ms during active flips
    if (isTurning && rawMs > 0) {
      if (rawMs > 30) {
        slowFrameStreak++;
        if (slowFrameStreak >= 4 && activeDprScale > 0.72) {
          activeDprScale = activeDprScale > 0.86 ? 0.85 : 0.72;
          slowFrameStreak = 0;
          const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * activeDprScale;
          canvas.width = Math.max(1, Math.floor(canvasCssW * dpr));
          canvas.height = Math.max(1, Math.floor(canvasCssH * dpr));
        }
      } else {
        slowFrameStreak = 0;
      }
    }

    // 1. Page turn spring physics (cover moves purposefully slower & heavier than flexible sheets)
    if (isTurning) {
      const leaf = LEAVES[turningLeaf];
      const stiffness = leaf && leaf.isCover ? 14.0 : 20.5;
      const damping = leaf && leaf.isCover ? 7.3 : 8.8; // smooth natural settle without harsh bounce!
      const force = (targetP - turnP) * stiffness;
      turnVel += (force - turnVel * damping) * dt;
      turnP += turnVel * dt;

      curlAmp = Math.max(-0.35, Math.min(0.65, Math.abs(turnVel) * 0.24));

      if (turnP <= 0) { turnP = 0; turnVel = Math.max(0, turnVel * 0.05); }
      if (turnP >= 1) { turnP = 1; turnVel = Math.min(0, turnVel * 0.05); }

      if (Math.abs(targetP - turnP) < 0.0022 && Math.abs(turnVel) < 0.012) {
        const landedSpread = targetP >= 0.5 ? turningLeaf + 1 : turningLeaf;
        isTurning = false;
        turnP = 0;
        turnVel = 0;
        curlAmp = 0;
        spreadIndex = landedSpread;
        syncPortraitIndexToSpread();
        camX = isPortraitMode ? computePortraitRestingX(portraitStepIdx) : camTargetX;
        updateIndicator();

        if (pendingSteps !== 0) {
          const dir = pendingSteps > 0 ? 1 : -1;
          pendingSteps -= dir;
          dir > 0 ? stepForward() : stepBackward();
          needsMore = isTurning || isCamGliding;
        }
      } else {
        needsMore = true;
      }
    }

    // 2. Smooth spring camera tracking in portrait mobile (eliminates any snap between left/right pages)
    if (isCamGliding) {
      const stiffnessCam = 24.0;
      const dampingCam = 9.6;
      const camForce = (camTargetX - camX) * stiffnessCam;
      camVelX += (camForce - camVelX * dampingCam) * dt;
      camX += camVelX * dt;
      if (Math.abs(camTargetX - camX) < 0.0025 && Math.abs(camVelX) < 0.012) {
        camX = camTargetX;
        camVelX = 0;
        isCamGliding = false;
      } else {
        needsMore = true;
      }
    }

    // 3. Subtle resting corner hover-peel spring
    if (Math.abs(targetHoverPeel - hoverPeel) > 0.0004) {
      hoverPeel += (targetHoverPeel - hoverPeel) * Math.min(1, dt * 12.0);
      needsMore = true;
    } else {
      hoverPeel = targetHoverPeel;
    }

    drawScene();

    if (needsMore) {
      rafId = requestAnimationFrame(tick);
    } else {
      stopLoop();
    }
  }

  function beginLeafTurn(leafIdx, toP, initialVel) {
    if (leafIdx < 0 || leafIdx >= LEAVES.length) return;
    turningLeaf = leafIdx;
    turnDir = toP === 1 ? 1 : -1;
    turnP = toP === 1 ? 0 : 1;
    targetP = toP;
    turnVel = initialVel || 0;
    hoverPeel = 0;
    targetHoverPeel = 0;
    isTurning = true;
    startLoop();
  }

  function stepForward() {
    if (isDragging) return;
    if (isTurning) {
      if (pendingSteps < 2) pendingSteps++;
      return;
    }

    if (isPortraitMode) {
      if (portraitStepIdx >= PORTRAIT_STEPS.length - 1) return;
      turnCamFromX = computePortraitRestingX(portraitStepIdx);
      portraitStepIdx++;
      const nextStep = PORTRAIT_STEPS[portraitStepIdx];
      turnCamToX = computePortraitRestingX(portraitStepIdx);
      camTargetX = turnCamToX;
      if (nextStep.spread !== spreadIndex) {
        beginLeafTurn(spreadIndex, 1, 0.25);
      } else {
        isCamGliding = true;
        updateIndicator();
        startLoop();
      }
      return;
    }

    if (spreadIndex >= LEAVES.length) return;
    beginLeafTurn(spreadIndex, 1, 0.25);
  }

  function stepBackward() {
    if (isDragging) return;
    if (isTurning) {
      if (pendingSteps > -2) pendingSteps--;
      return;
    }

    if (isPortraitMode) {
      if (portraitStepIdx <= 0) return;
      turnCamFromX = computePortraitRestingX(portraitStepIdx);
      portraitStepIdx--;
      const prevStep = PORTRAIT_STEPS[portraitStepIdx];
      turnCamToX = computePortraitRestingX(portraitStepIdx);
      camTargetX = turnCamToX;
      if (prevStep.spread !== spreadIndex) {
        beginLeafTurn(spreadIndex - 1, 0, -0.25);
      } else {
        isCamGliding = true;
        updateIndicator();
        startLoop();
      }
      return;
    }

    if (spreadIndex <= 0) return;
    beginLeafTurn(spreadIndex - 1, 0, -0.25);
  }

  if (prevBtn) prevBtn.addEventListener('click', stepBackward);
  if (nextBtn) nextBtn.addEventListener('click', stepForward);

  function onKeyDown(e) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepForward();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepBackward();
    }
  }
  canvas.addEventListener('keydown', onKeyDown);

  // =========================================================================
  // Unified Drag-to-Flip, Hover Peel, Click & Touch Interaction
  // =========================================================================
  function onPointerDown(e) {
    if (isTurning || (e.pointerType === 'mouse' && e.button !== 0)) return;
    activePointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragStartTime = performance.now();
    dragMoved = false;
    dragDecided = false;

    const rect = canvas.getBoundingClientRect();
    canvasRectLeft = rect.left;
    canvasRectTop = rect.top;
    canvasCssW = Math.max(1, rect.width);
    canvasCssH = Math.max(1, rect.height);
    const relY = (e.clientY - rect.top) / canvasCssH;
    cornerBias = Math.max(-1, Math.min(1, (0.5 - relY) * 2));
  }
  canvas.addEventListener('pointerdown', onPointerDown);

  function onPointerMove(e) {
    // Subtle hover readiness cue on desktop idle outer margins (zero layout reads per move)
    if (activePointerId === null && e.pointerType === 'mouse' && !isTurning && !isDragging && !isPortraitMode && isBookVisible) {
      const localX = e.clientX - canvasRectLeft;
      const localY = e.clientY - canvasRectTop;
      if (localX >= 0 && localX <= canvasCssW && localY >= 0 && localY <= canvasCssH) {
        const rx = localX / Math.max(1, canvasCssW);
        let nextHover = 0;
        if (rx > 0.72 && spreadIndex < LEAVES.length) nextHover = 0.048;
        else if (rx < 0.28 && spreadIndex > 0) nextHover = -0.048;
        if (Math.abs(nextHover - targetHoverPeel) > 0.001) {
          targetHoverPeel = nextHover;
          startLoop();
        }
      } else if (targetHoverPeel !== 0) {
        targetHoverPeel = 0;
        startLoop();
      }
      return;
    }

    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;

    if (!dragDecided) {
      if (Math.hypot(dx, dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.12) {
        activePointerId = null;
        return;
      }
      dragDecided = true;
      dragMoved = true;

      if (dx < 0) {
        if (isPortraitMode) {
          if (portraitStepIdx >= PORTRAIT_STEPS.length - 1) { activePointerId = null; return; }
          const nextStep = PORTRAIT_STEPS[portraitStepIdx + 1];
          if (nextStep.spread === spreadIndex) {
            dragMode = 'pan';
            dragPanStartCamX = camX;
            isDragging = true;
            canvas.classList.add('is-dragging');
            return;
          }
        } else if (spreadIndex >= LEAVES.length) {
          activePointerId = null;
          return;
        }
        dragMode = 'flip';
        turnDir = 1;
        turningLeaf = spreadIndex;
        turnP = 0;
        if (isPortraitMode) {
          turnCamFromX = computePortraitRestingX(portraitStepIdx);
          turnCamToX = computePortraitRestingX(Math.min(PORTRAIT_STEPS.length - 1, portraitStepIdx + 1));
        }
        hoverPeel = 0;
        targetHoverPeel = 0;
        isDragging = true;
        canvas.classList.add('is-dragging');
      } else {
        if (isPortraitMode) {
          if (portraitStepIdx <= 0) { activePointerId = null; return; }
          const prevStep = PORTRAIT_STEPS[portraitStepIdx - 1];
          if (prevStep.spread === spreadIndex) {
            dragMode = 'pan';
            dragPanStartCamX = camX;
            isDragging = true;
            canvas.classList.add('is-dragging');
            return;
          }
        } else if (spreadIndex <= 0) {
          activePointerId = null;
          return;
        }
        dragMode = 'flip';
        turnDir = -1;
        turningLeaf = spreadIndex - 1;
        turnP = 1;
        if (isPortraitMode) {
          turnCamFromX = computePortraitRestingX(portraitStepIdx);
          turnCamToX = computePortraitRestingX(Math.max(0, portraitStepIdx - 1));
        }
        hoverPeel = 0;
        targetHoverPeel = 0;
        isDragging = true;
        canvas.classList.add('is-dragging');
      }
    }

    if (!isDragging) return;
    const span = Math.max(150, canvasCssW * (isPortraitMode ? 0.72 : 0.48));
    if (dragMode === 'pan') {
      const targetPan = dragDirPan(dx, span);
      camX = Math.max(-PORTRAIT_CENTER_X, Math.min(PORTRAIT_CENTER_X, targetPan));
      drawScene();
      return;
    }

    turnP = turnDir === 1
      ? Math.max(0, Math.min(1, -dx / span))
      : Math.max(0, Math.min(1, 1 - dx / span));
    curlAmp = Math.sin(turnP * Math.PI) * 0.42;
    drawScene();
  }

  function dragDirPan(dx, span) {
    const progress = -dx / span;
    return dragPanStartCamX + progress * (PORTRAIT_CENTER_X * 2);
  }

  function onPointerUp(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const wasDragging = isDragging;
    const wasMoved = dragMoved;
    const dx = e.clientX - dragStartX;
    const elapsed = Math.max(1, performance.now() - dragStartTime);
    const velPx = dx / elapsed;

    activePointerId = null;
    isDragging = false;
    dragMoved = false;
    dragDecided = false;
    canvas.classList.remove('is-dragging');

    if (!wasMoved) {
      const rect = canvas.getBoundingClientRect();
      const relX = e.clientX - rect.left;
      const split = isPortraitMode ? 0.35 : 0.5;
      if (relX >= rect.width * split) stepForward();
      else stepBackward();
      return;
    }

    if (!wasDragging) return;

    const isFlick = Math.abs(velPx) > 0.38 && Math.abs(dx) > 26;
    if (dragMode === 'pan') {
      const currStep = PORTRAIT_STEPS[portraitStepIdx];
      if (currStep.side === 'left' && (camX > -0.14 || (isFlick && velPx < 0))) {
        portraitStepIdx = Math.min(PORTRAIT_STEPS.length - 1, portraitStepIdx + 1);
      } else if (currStep.side === 'right' && (camX < 0.14 || (isFlick && velPx > 0))) {
        portraitStepIdx = Math.max(0, portraitStepIdx - 1);
      }
      camTargetX = computePortraitRestingX(portraitStepIdx);
      isCamGliding = true;
      updateIndicator();
      startLoop();
      return;
    }

    if (turnDir === 1) {
      const complete = turnP > 0.34 || (isFlick && velPx < 0);
      targetP = complete ? 1 : 0;
      turnVel = complete ? Math.max(0.85, Math.abs(velPx) * 1.4) : -Math.max(0.55, Math.abs(velPx));
      if (isPortraitMode && complete) {
        portraitStepIdx = Math.min(PORTRAIT_STEPS.length - 1, portraitStepIdx + 1);
        camTargetX = computePortraitRestingX(portraitStepIdx);
      }
    } else {
      const complete = turnP < 0.66 || (isFlick && velPx > 0);
      targetP = complete ? 0 : 1;
      turnVel = complete ? -Math.max(0.85, Math.abs(velPx) * 1.4) : Math.max(0.55, Math.abs(velPx));
      if (isPortraitMode && complete) {
        portraitStepIdx = Math.max(0, portraitStepIdx - 1);
        camTargetX = computePortraitRestingX(portraitStepIdx);
      }
    }
    isTurning = true;
    startLoop();
  }

  function onPointerLeave() {
    if (targetHoverPeel !== 0) {
      targetHoverPeel = 0;
      startLoop();
    }
  }

  canvas.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  function onWheel(e) {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.35 && Math.abs(e.deltaX) > 22) {
      e.preventDefault();
      if (wheelLock || isTurning) return;
      wheelLock = true;
      if (e.deltaX > 0) stepForward();
      else stepBackward();
      window.setTimeout(() => { wheelLock = false; }, 420);
    }
  }
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // =========================================================================
  // Responsive ResizeObserver + Orientation Safety (Never Interrupts Active Turns!)
  // =========================================================================
  function resizeCanvas(force) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    canvasRectLeft = rect.left;
    canvasRectTop = rect.top;

    if (!force && w === lastVw && Math.abs(h - lastVh) < 48) return;
    lastVw = w;
    lastVh = h;
    canvasCssW = w;
    canvasCssH = h;

    const prevPortrait = isPortraitMode;
    isPortraitMode = w < 640 || (w < 740 && window.innerHeight > w * 1.1);

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * activeDprScale;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));

    if (prevPortrait !== isPortraitMode) {
      if (isPortraitMode) {
        const match = PORTRAIT_STEPS.findIndex((s) => s.spread === spreadIndex);
        portraitStepIdx = match >= 0 ? match : 0;
        camTargetX = computePortraitRestingX(portraitStepIdx);
        camX = camTargetX;
      } else {
        spreadIndex = PORTRAIT_STEPS[portraitStepIdx].spread;
        camTargetX = computeSpreadCamX(spreadIndex);
        camX = camTargetX;
      }
      isCamGliding = false;
      camVelX = 0;
    } else if (!isCamGliding) {
      camTargetX = isPortraitMode ? computePortraitRestingX(portraitStepIdx) : computeSpreadCamX(spreadIndex);
      camX = camTargetX;
    }

    updateIndicator();
    drawScene();
  }

  function scheduleResize(force) {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => resizeCanvas(force), 80);
  }

  const ro = 'ResizeObserver' in window ? new ResizeObserver(() => scheduleResize(false)) : null;
  if (ro) ro.observe(canvas);
  const onWinResize = () => scheduleResize(false);
  const onOrient = () => scheduleResize(true);
  window.addEventListener('resize', onWinResize, { passive: true });
  window.addEventListener('orientationchange', onOrient, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onWinResize, { passive: true });
  }

  function onVisChange() {
    if (document.hidden && (isTurning || isCamGliding)) {
      stopLoop();
      if (isTurning) {
        spreadIndex = targetP >= 0.5 ? turningLeaf + 1 : turningLeaf;
        isTurning = false;
        turnP = 0;
        turnVel = 0;
        curlAmp = 0;
        syncPortraitIndexToSpread();
      }
      camX = camTargetX;
      camVelX = 0;
      isCamGliding = false;
      updateIndicator();
      drawScene();
    }
  }
  document.addEventListener('visibilitychange', onVisChange);

  let io = null;
  let prewarmIo = null;
  function syncCachedRect() {
    const r = canvas.getBoundingClientRect();
    canvasRectLeft = r.left;
    canvasRectTop = r.top;
  }
  window.addEventListener('scroll', syncCachedRect, { passive: true });
  function onContextLost(e) {
    e.preventDefault();
    stopLoop();
    showFallback();
  }
  canvas.addEventListener('webglcontextlost', onContextLost);

  window.addEventListener('pagehide', () => {
    stopLoop();
    clearTimeout(autoOpenTimer);
    clearTimeout(resizeTimer);
    clearTimeout(fontTimer);
    clearTimeout(prewarmTimer);
    if (ro) ro.disconnect();
    if (io) io.disconnect();
    if (prewarmIo) prewarmIo.disconnect();
    window.removeEventListener('scroll', syncCachedRect);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerleave', onPointerLeave);
    canvas.removeEventListener('wheel', onWheel);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('resize', onWinResize);
    window.removeEventListener('orientationchange', onOrient);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', onWinResize);
    }
    document.removeEventListener('visibilitychange', onVisChange);
    createdBuffers.forEach((b) => gl.deleteBuffer(b));
    createdTextures.forEach((t) => gl.deleteTexture(t));
    createdPrograms.forEach((p) => gl.deleteProgram(p));
  });

  // Boot cleanly & verify zero WebGL errors
  resizeCanvas(true);
  const glErr = gl.getError();
  if (glErr !== gl.NO_ERROR) {
    console.error('Phishora WebGL book error:', glErr);
  }

  if ('IntersectionObserver' in window) {
    // Lazy-stream remaining book textures cleanly when user approaches the #about section
    prewarmIo = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            startPrewarmTextures();
            prewarmIo.disconnect();
            break;
          }
        }
      },
      { rootMargin: '120% 0px' }
    );
    prewarmIo.observe(section);

    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const visibleNow = entry.intersectionRatio > 0;
          if (visibleNow !== isBookVisible) {
            isBookVisible = visibleNow;
            if (visibleNow && needsRedraw) {
              drawScene();
            }
          }
          if (entry.intersectionRatio >= 0.4 && !hasAutoOpened && spreadIndex === 0 && !isTurning) {
            clearTimeout(autoOpenTimer);
            autoOpenTimer = window.setTimeout(() => {
              if (!hasAutoOpened && spreadIndex === 0 && !isTurning && !isDragging) {
                hasAutoOpened = true;
                stepForward();
              }
            }, 950);
          } else if (entry.intersectionRatio < 0.4) {
            clearTimeout(autoOpenTimer);
          }
        }
      },
      { threshold: [0, 0.4] }
    );
    io.observe(section);
  }
})();
