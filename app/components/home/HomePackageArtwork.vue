<script lang="ts">
const ART_PARTS = {
  blur: 'url',
  density: 'url',
  islands: 'url',
  clusters: 'url',
  contour: 'url',
  magnifier: 'href',
  outside: 'url',
  package: 'href',
  lens: 'href',
  codeWindow: 'url',
  codeColor: 'url',
} as const;
</script>

<script setup lang="ts">
import { Record } from 'effect';
import { useId } from 'vue';

const prefix = useId();

const parts = Record.map(ART_PARTS, (kind, name) => {
  const id = `${prefix}-${name}`;

  return { id, reference: kind === 'url' ? `url(#${id})` : `#${id}` };
});
</script>

<template>
  <div class="home-package-artwork" aria-hidden="true">
    <div class="artwork-figure">
      <svg viewBox="0 0 640 600" fill="none" focusable="false" class="artwork-contours">
        <defs>
          <filter :id="parts.blur.id" x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="1.75" />
          </filter>
          <radialGradient :id="parts.density.id">
            <stop stop-color="white" />
            <stop offset=".4" stop-color="white" stop-opacity=".75" />
            <stop offset="1" stop-color="white" stop-opacity="0" />
          </radialGradient>
          <pattern :id="parts.islands.id" width="220" height="180" patternUnits="userSpaceOnUse">
            <rect width="220" height="180" fill="white" opacity=".12" />
            <g :fill="parts.density.reference">
              <ellipse cx="25" cy="25" rx="24" ry="24" />
              <ellipse cx="100" cy="38" rx="48" ry="34" />
              <ellipse cx="193" cy="30" rx="26" ry="29" />
              <ellipse cx="49" cy="112" rx="45" ry="40" />
              <ellipse cx="148" cy="111" rx="49" ry="41" />
              <ellipse cx="199" cy="165" rx="18" ry="14" />
              <ellipse cx="88" cy="166" rx="27" ry="12" />
            </g>
          </pattern>
          <mask :id="parts.clusters.id" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="600">
            <rect width="640" height="600" :fill="parts.islands.reference" />
          </mask>
          <linearGradient :id="parts.contour.id" x1="140" y1="160" x2="500" y2="480" gradientUnits="userSpaceOnUse">
            <stop stop-color="currentColor" stop-opacity=".8" />
            <stop offset=".45" stop-color="currentColor" />
            <stop offset=".75" stop-color="currentColor" stop-opacity=".65" />
            <stop offset="1" stop-color="currentColor" stop-opacity=".15" />
          </linearGradient>
          <path
            :id="parts.magnifier.id"
            d="M501.271 321.446A92 92 0 1 0 476.446 346.271L566.446 436.271A17.554 17.554 0 0 0 591.271 411.446Z"
          />
          <mask :id="parts.outside.id" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="600">
            <rect width="640" height="600" fill="white" />
            <use
              :href="parts.magnifier.reference"
              transform="translate(-120 -60)"
              fill="black"
              stroke="black"
              stroke-width="14"
              stroke-linejoin="round"
            />
          </mask>
          <g
            :id="parts.package.id"
            fill="none"
            :stroke="parts.contour.reference"
            stroke-width="5"
            stroke-linejoin="round"
          >
            <g :mask="parts.outside.reference">
              <path d="M130 225 310 125 490 225 310 330ZM130 225v190l180 105 180-105V225M310 330v190" />
            </g>
          </g>
          <g
            :id="parts.lens.id"
            transform="translate(-120 -60)"
            fill="none"
            :stroke="parts.contour.reference"
            stroke-width="5"
            stroke-linejoin="round"
          >
            <use :href="parts.magnifier.reference" />
            <circle cx="425" cy="270" r="72" stroke-width="3.5" opacity=".85" :mask="parts.clusters.reference" />
          </g>
        </defs>
        <use :href="parts.package.reference" :filter="parts.blur.reference" :mask="parts.clusters.reference" />
        <use :href="parts.lens.reference" :filter="parts.blur.reference" opacity=".8" />
      </svg>
      <svg viewBox="0 0 640 600" focusable="false" class="artwork-code">
        <defs>
          <clipPath :id="parts.codeWindow.id"><circle cx="425" cy="270" r="69" /></clipPath>
          <linearGradient :id="parts.codeColor.id" x1="350" y1="200" x2="490" y2="340" gradientUnits="userSpaceOnUse">
            <stop stop-color="currentColor" />
            <stop offset="1" stop-color="currentColor" stop-opacity=".5" />
          </linearGradient>
        </defs>
        <g transform="translate(-120 -60)" :clip-path="parts.codeWindow.reference">
          <text
            transform="translate(80.75 51.3) scale(.81)"
            font-family="ui-monospace, monospace"
            font-size="11"
            :fill="parts.codeColor.reference"
          >
            <tspan x="356" y="223">export function inspect(pkg) {</tspan>
            <tspan x="365" y="236">const files = pkg.files;</tspan>
            <tspan x="365" y="249">return files.map(file =&gt; ({</tspan>
            <tspan x="374" y="262">path: file.path,</tspan>
            <tspan x="374" y="275">bytes: file.size,</tspan>
            <tspan x="374" y="288">changed: true</tspan>
            <tspan x="365" y="301">}));</tspan>
            <tspan x="356" y="314">}</tspan>
          </text>
        </g>
      </svg>
    </div>
  </div>
</template>

<style scoped>
.home-package-artwork {
  position: relative;
  isolation: isolate;
  height: 22rem;
  width: 100%;
  overflow: hidden;
  pointer-events: none;
  color: var(--color-primary);
  mask-image: linear-gradient(to bottom, transparent, black 12%, black 75%, transparent);
}
.artwork-figure {
  position: absolute;
  width: 480px;
  height: 450px;
  top: -40px;
  left: 50%;
  transform: translateX(-50%);
}
.artwork-contours,
.artwork-code {
  position: absolute;
  inset: 0;
  height: auto;
  width: 100%;
  mask-image: radial-gradient(circle at 0.75px 0.75px, black 0.6px, transparent 0.85px);
  mask-size: 2.5px 2.5px;
}
.artwork-contours {
  opacity: 0.9;
}
.artwork-code {
  opacity: 0.8;
}
@media (min-width: 1024px) {
  .home-package-artwork {
    position: absolute;
    z-index: -1;
    inset: -3rem 0 auto;
    height: 48rem;
    mask-image: linear-gradient(to right, transparent 20%, black 45%);
  }
  .artwork-figure {
    width: 1000px;
    height: 937.5px;
    top: -70px;
    right: -260px;
    left: auto;
    transform: none;
  }
}
</style>
