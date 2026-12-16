/* SPDX-License-Identifier: GPL-3.0-only */
import { paintWithGlow, stampColumnGlow } from "../../render/softGlow.mjs";
import { clamp, DEFAULTS, QUALITY } from "../../core/config.mjs";
import {
  DYNAMIC_RANGE_POWER,
  MIN_BAR_HEIGHT,
  BAR_COUNT,
  MIN_FREQ,
  MAX_FREQ
} from "../../audio/AudioFeatures.mjs";

// Monstercat-style Spectrum tuning: edit these to change the look and feel.
export const SPECTRUM_MIN_HZ = 30;
export const SPECTRUM_MAX_HZ = 16000;
export const TILT_DB_PER_OCTAVE = 3;          // lifts the naturally weaker treble
export const TILT_MIN_DB = -3;               // limits how much the tilt may cut the bass
export const DYNAMIC_WINDOW_DB = 36;          // smaller = taller contrast
export const PEAK_RELEASE_DB_PER_SECOND = 6;  // auto-gain recovery after loud parts
export const MIN_CEILING_DB = -50;            // stops auto-gain from amplifying noise
export const PUNCH_CURVE = 1.35;              // higher = only hits stand tall
export const MONSTERCAT_SPREAD = 1.3;         // lower = wider hills
export const NEIGHBOUR_SMOOTH_PASSES = 2;     // more = rounder, softer peaks
export const RISE_STIFFNESS = 30;             // higher = snappier rise
export const FALL_STIFFNESS = 14;             // lower = longer, silkier fall
export const KICK_SENSITIVITY = 3;            // higher = more kicks flash the glow
export const KICK_DECAY_SECONDS = 0.18;       // how long each flash lingers
export const MIN_GLOW = 14;
export const MAX_GLOW = 44;
const MAX_PARTICLES = 66;

/**
 * Compatibility configuration for retained legacy lane-analysis exports and
 * established Roseglass renderer styling. The active drawSpectrum path does not
 * route frequency lanes; it uses the tuning constants above.
 */
export const SPECTRUM_DSP_CONFIG = Object.freeze({
  barCount: BAR_COUNT,
  minFreq: MIN_FREQ,
  maxFreq: MAX_FREQ,
  bassRangeHz: Object.freeze([20, 250]),
  midRangeHz: Object.freeze([250, 4000]),
  trebleRangeHz: Object.freeze([4000, 16000]),
  bassWeight: 1.12,
  midWeight: 1.00,
  trebleWeight: 0.88,
  attackSpeed: 0.054,
  // Keep the natural lane body, but switch decisive downward transitions into
  // a clean fall-to-zero cycle before the next upward attack is admitted.
  decaySpeed: 0.21,
  fallToZero: Object.freeze({
    // Require a meaningful, persistent decline before latching a full fall.
    // Short FFT dips should not desynchronise neighbouring columns.
    dropRatio: 0.36,
    minDropPx: 1.2,
    candidateSeconds: 0.045,
    decayMultiplier: 0.38,
    zeroSnapPx: 0.45,
    restSeconds: 0.065
  }),
  laneTiming: Object.freeze({
    bass: Object.freeze({ attack: 1.00, decay: 0.92 }),
    mid: Object.freeze({ attack: 1.08, decay: 0.88 }),
    treble: Object.freeze({ attack: 0.96, decay: 0.78 })
  }),
  // Broader lane-local smoothing suppresses isolated FFT-bin flicker before
  // the columns enter their temporal envelopes.
  neighborSmoothPasses: 3,
  neighborSmoothRadius: 3,
  edgeTaper: 4,
  // Stronger full-row coupling acts only on presentation heights, never on
  // the three independent DSP channel buffers. This removes the visible
  // three-block seam while keeping local frequency detail recognizable.
  contourSmoothingRadius: 5,
  contourSmoothingPasses: 2,
  contourCouplingStrength: 0.50,
  laneSeamBlendBars: 8,
  laneSeamBlendStrength: 0.84,
  // A small presentation envelope keeps the entire assembled silhouette
  // connected between frames without changing per-lane attack/release state.
  contourAttack: 0.010,
  // A slightly slower render envelope prevents frame-to-frame sparkle while
  // remaining short enough not to create a visible second release tail.
  contourDecay: 0.078,
  contourPeakDecay: 0.068,
  // Keep historical peak caps as a restrained accent, not the main shape.
  connectedContourPeakBlend: 0.12,
  peakCapMinSeparationPx: 5.0,
  connectedContourTension: 0.68,
  connectedContourGlowWidth: 5.0,
  connectedContourGlowOpacity: 0.086,
  connectedContourStrokeOpacity: 0.30,
  connectedContourBeatOpacity: 0.085,
  // Mid-tempo Trap Nation-inspired bounce: less transient-wide pumping,
  // stronger bass accent, and a more measured shared release.
  beatBounceStrength: 0.052,
  beatBounceAttack: 0.060,
  beatBounceRelease: 0.18,
  beatBounceLaneWeights: Object.freeze([1.0, 0.12, 0.025]),
  // Bounce only fresh upward motion. A beat must not re-inflate a bar whose
  // target is already below its current height and is therefore falling.
  beatBounceRiseGateHeight: 8.0,
  dynamicRangePower: DYNAMIC_RANGE_POWER,
  minBarHeight: MIN_BAR_HEIGHT,
  zeroSnapThreshold: 0.004,
  // Audio-reactive rendering controls. These modulate the existing Roseglass
  // palette and illuminate the complete bar body; they do not create new UI.
  colorReactStrength: 0.42,
  colorSmoothTime: 0.22,
  maxHueShiftDeg: 5.5,
  fullColumnGlowSpread: 5.5,
  fullColumnGlowBase: 0.035,
  fullColumnGlowEnergy: 0.17,
  fullColumnGlowBeat: 0.075
});

export const barCount = SPECTRUM_DSP_CONFIG.barCount;
export const minFreq = SPECTRUM_DSP_CONFIG.minFreq;
export const maxFreq = SPECTRUM_DSP_CONFIG.maxFreq;
export const bassRangeHz = SPECTRUM_DSP_CONFIG.bassRangeHz;
export const midRangeHz = SPECTRUM_DSP_CONFIG.midRangeHz;
export const trebleRangeHz = SPECTRUM_DSP_CONFIG.trebleRangeHz;
export const bassWeight = SPECTRUM_DSP_CONFIG.bassWeight;
export const midWeight = SPECTRUM_DSP_CONFIG.midWeight;
export const trebleWeight = SPECTRUM_DSP_CONFIG.trebleWeight;
export const attackSpeed = SPECTRUM_DSP_CONFIG.attackSpeed;
export const decaySpeed = SPECTRUM_DSP_CONFIG.decaySpeed;
export const bassAttack = attackSpeed * SPECTRUM_DSP_CONFIG.laneTiming.bass.attack;
export const bassDecay = decaySpeed * SPECTRUM_DSP_CONFIG.laneTiming.bass.decay;
export const midAttack = attackSpeed * SPECTRUM_DSP_CONFIG.laneTiming.mid.attack;
export const midDecay = decaySpeed * SPECTRUM_DSP_CONFIG.laneTiming.mid.decay;
export const trebleAttack = attackSpeed * SPECTRUM_DSP_CONFIG.laneTiming.treble.attack;
export const trebleDecay = decaySpeed * SPECTRUM_DSP_CONFIG.laneTiming.treble.decay;
export const neighborSmoothPasses = SPECTRUM_DSP_CONFIG.neighborSmoothPasses;
export const edgeTaper = SPECTRUM_DSP_CONFIG.edgeTaper;

// Compatibility aliases for callers from pre-v0.1.39 integrations; the active
// renderer uses the explicit bass / mid / treble lane names above.
export const crispRangeHz = trebleRangeHz;
export const crispAttack = trebleAttack;
export const crispDecay = trebleDecay;
export const ambientAttack = midAttack;
export const ambientDecay = midDecay;
export const crispWeight = trebleWeight;

export const waveSpreadRadius = SPECTRUM_DSP_CONFIG.neighborSmoothRadius;
export const waveSmoothPasses = neighborSmoothPasses;
export const smoothingPasses = neighborSmoothPasses;
export const spatialSmoothRadius = waveSpreadRadius;
export const DYNAMIC_RANGE_FLOOR = 0.004;
export const zeroSnapThreshold = SPECTRUM_DSP_CONFIG.zeroSnapThreshold;
// Peak-source caps reach approximately 2% in 0.16s so historical peaks do not
// keep the connected crest visibly elevated after the live bar body falls.
export const peakHoldDecayPerSecond = Math.log(50) / 0.16;

export const CHANNEL_BASS = 0;
export const CHANNEL_MID = 1;
export const CHANNEL_TREBLE = 2;
// Compatibility aliases retained for older integrations.
export const CHANNEL_AMBIENT = CHANNEL_MID;
export const CHANNEL_CRISP = CHANNEL_TREBLE;

const MAX_DISPLAY_COLUMNS = 320;
const DISPLAY_EDGE_BARS = edgeTaper;
const CHANNEL_CONFIG = Object.freeze([
  Object.freeze({ id: CHANNEL_BASS, name: "bass", attack: bassAttack, decay: bassDecay }),
  Object.freeze({ id: CHANNEL_MID, name: "mid", attack: midAttack, decay: midDecay }),
  Object.freeze({ id: CHANNEL_TREBLE, name: "treble", attack: trebleAttack, decay: trebleDecay })
]);
const WAVE_KERNELS = new Map();
const displayCache = new WeakMap();
const lerp = (start, end, amount) => start + (end - start) * amount;
const smoothstep = (value) => { const t = clamp(value, 0, 1); return t * t * (3 - 2 * t); };

function getGaussianKernel(radius) {
  const safeRadius = Math.max(1, Math.min(8, Math.floor(radius)));
  if (WAVE_KERNELS.has(safeRadius)) return WAVE_KERNELS.get(safeRadius);
  const sigma = Math.max(0.8, safeRadius * 0.62);
  const kernel = new Float32Array(safeRadius * 2 + 1);
  let total = 0;
  for (let offset = -safeRadius; offset <= safeRadius; offset += 1) {
    const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
    kernel[offset + safeRadius] = weight;
    total += weight;
  }
  for (let index = 0; index < kernel.length; index += 1) kernel[index] /= total;
  WAVE_KERNELS.set(safeRadius, kernel);
  return kernel;
}

/** Generic Gaussian smoothing helper retained for the full measured spectrum. */
export function smoothWaveField(input, output, scratchA, scratchB, radius = waveSpreadRadius, passes = waveSmoothPasses) {
  const length = Math.min(input?.length || 0, output?.length || 0, scratchA?.length || 0, scratchB?.length || 0);
  if (!length) return output;
  scratchA.set(input.subarray ? input.subarray(0, length) : Array.from(input).slice(0, length));
  let read = scratchA;
  let write = scratchB;
  const safeRadius = Math.max(1, Math.min(8, Math.floor(radius)));
  const kernel = getGaussianKernel(safeRadius);
  const passCount = Math.max(1, Math.min(4, Math.floor(passes) || neighborSmoothPasses));
  for (let pass = 0; pass < passCount; pass += 1) {
    for (let index = 0; index < length; index += 1) {
      let sum = 0;
      for (let offset = -safeRadius; offset <= safeRadius; offset += 1) {
        const sampleIndex = Math.max(0, Math.min(length - 1, index + offset));
        sum += read[sampleIndex] * kernel[offset + safeRadius];
      }
      write[index] = sum;
    }
    const swap = read;
    read = write;
    write = swap;
  }
  output.set(read.subarray(0, length));
  return output;
}

/** Raised-cosine taper on only the two outer edges of the full spectrum. */
export function waveEdgeFactor(index, length, edgeBars = DISPLAY_EDGE_BARS) {
  const edge = Math.max(1, Math.min(Math.floor(edgeBars), Math.floor(length / 2)));
  const distance = Math.min(index, length - 1 - index);
  if (distance >= edge) return 1;
  if (distance <= 0) return 0;
  const progress = distance / Math.max(1, edge - 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * progress);
}

export function taperWaveEdges(values, edgeBars = DISPLAY_EDGE_BARS) {
  for (let index = 0; index < Math.floor((values?.length || 0) / 2); index += 1) {
    const factor = waveEdgeFactor(index, values.length, edgeBars);
    values[index] *= factor;
    values[values.length - 1 - index] *= factor;
  }
  if (values?.length) {
    values[0] = 0;
    values[values.length - 1] = 0;
  }
  return values;
}

/**
 * Presentation-only smoothing for the assembled bar row. The frequency lanes
 * have already completed their own DSP and envelope updates; this helper only
 * softens the visible joins so the row reads as one continuous wave instead
 * of three adjacent blocks. It never writes into channel raw/target/current
 * buffers or changes channel ownership.
 */
export function applyPresentationContourCoupling(
  values,
  blurred,
  scratchA,
  scratchB,
  segments,
  config = SPECTRUM_DSP_CONFIG
) {
  const length = Math.min(
    values?.length || 0,
    blurred?.length || 0,
    scratchA?.length || 0,
    scratchB?.length || 0
  );
  if (!length) return values;

  smoothWaveField(
    values,
    blurred,
    scratchA,
    scratchB,
    config.contourSmoothingRadius,
    config.contourSmoothingPasses
  );

  const boundaries = (segments || [])
    .flatMap((channelSegments) => (channelSegments || []).map((segment) => segment.end))
    .filter((boundary) => boundary > 0 && boundary < length)
    .sort((a, b) => a - b);
  const seamRadius = Math.max(1, Math.floor(config.laneSeamBlendBars));

  for (let index = 0; index < length; index += 1) {
    values[index] = lerp(
      values[index],
      blurred[index],
      clamp(config.contourCouplingStrength, 0, 0.82)
    );
  }

  // Explicitly couple mirrored bars across each lane boundary. A blur alone
  // softens a seam but can leave a visible height step when adjacent lanes have
  // very different energy. Pair blending makes the boundary bars nearly meet;
  // the weight fades smoothly over the configured span. This is presentation
  // only and never writes into the independent channel buffers.
  scratchA.set(values.subarray(0, length));
  for (const boundary of boundaries) {
    for (let offset = 0; offset < seamRadius; offset += 1) {
      const left = boundary - 1 - offset;
      const right = boundary + offset;
      if (left < 0 || right >= length) continue;
      const progress = offset / Math.max(1, seamRadius - 1);
      const weight = clamp(config.laneSeamBlendStrength * (1 - smoothstep(progress)), 0, 0.98);
      const midpoint = (scratchA[left] + scratchA[right]) * 0.5;
      values[left] = lerp(scratchA[left], midpoint, weight);
      values[right] = lerp(scratchA[right], midpoint, weight);
    }
  }
  return values;
}

function getFrequencyWeight(centerHz) {
  // Weight changes are frequency-continuous at the bass/mid/treble boundaries.
  // Each bar still belongs to exactly one channel; this only shapes its own gain.
  if (centerHz <= bassRangeHz[0]) return bassWeight;
  if (centerHz < bassRangeHz[1]) {
    const t = Math.log(centerHz / bassRangeHz[0]) / Math.log(bassRangeHz[1] / bassRangeHz[0]);
    return bassWeight + (midWeight - bassWeight) * (t * t * (3 - 2 * t));
  }
  if (centerHz <= midRangeHz[1]) return midWeight;
  if (centerHz < maxFreq) {
    const t = Math.log(centerHz / midRangeHz[1]) / Math.log(maxFreq / midRangeHz[1]);
    return midWeight + (trebleWeight - midWeight) * (t * t * (3 - 2 * t));
  }
  return trebleWeight;
}

function allocateDisplayCounts(total, sourceCounts) {
  const sourceTotal = sourceCounts.reduce((sum, value) => sum + value, 0);
  const exact = sourceCounts.map((value) => total * value / Math.max(1, sourceTotal));
  const result = exact.map((value) => Math.floor(value));
  let remainder = total - result.reduce((sum, value) => sum + value, 0);
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);
  for (let index = 0; index < order.length && remainder > 0; index += 1, remainder -= 1) {
    result[order[index].index] += 1;
  }
  // At the supported minimum of 16 display bars, preserve all three lanes.
  for (let index = 0; index < result.length; index += 1) {
    if (result[index] === 0 && total >= result.length) {
      const donor = result.indexOf(Math.max(...result));
      if (donor >= 0 && result[donor] > 1) {
        result[donor] -= 1;
        result[index] = 1;
      }
    }
  }
  return result;
}

function createFallbackSourceMap(sourceLength) {
  const safeLength = Math.max(3, Math.floor(sourceLength) || 192);
  const counts = allocateDisplayCounts(safeLength, [33, 40, 27]);
  const ranges = [
    [minFreq, bassRangeHz[1]],
    [midRangeHz[0], midRangeHz[1]],
    [trebleRangeHz[0], maxFreq]
  ];
  const map = [];
  for (let channel = 0; channel < ranges.length; channel += 1) {
    const [low, high] = ranges[channel];
    const count = counts[channel];
    const ratio = Math.pow(high / low, 1 / count);
    for (let index = 0; index < count; index += 1) {
      const lowHz = low * Math.pow(ratio, index);
      const highHz = index === count - 1 ? high : low * Math.pow(ratio, index + 1);
      map.push({ lowHz, highHz, centerHz: Math.sqrt(lowHz * highHz) });
    }
  }
  return map;
}

/**
 * Build display bars per frequency lane before sampling any FFT values.
 * This is important at 48/64 bars: no display bar can aggregate source bins
 * from both sides of a bass/mid/treble boundary.
 */
export function createSpectrumChannelLayout(count, bandMap, sourceLength = bandMap?.length || 0) {
  const safeCount = Math.max(3, Math.floor(count) || barCount);
  const safeSourceLength = Math.max(3, Math.floor(sourceLength) || bandMap?.length || 192);
  const sourceMap = bandMap?.length >= safeSourceLength
    ? bandMap
    : createFallbackSourceMap(safeSourceLength);
  const sourceGroups = [[], [], []];

  for (let index = 0; index < safeSourceLength; index += 1) {
    const band = sourceMap[index];
    const centerHz = Number.isFinite(band?.centerHz)
      ? band.centerHz
      : Math.sqrt(Math.max(1, band?.lowHz || minFreq) * Math.max(1, band?.highHz || maxFreq));
    const channelId = centerHz < bassRangeHz[1]
      ? CHANNEL_BASS
      : centerHz < midRangeHz[1]
        ? CHANNEL_MID
        : CHANNEL_TREBLE;
    sourceGroups[channelId].push(index);
  }

  const displayCounts = allocateDisplayCounts(
    safeCount,
    sourceGroups.map((group) => group.length)
  );
  const channelIds = new Int8Array(safeCount);
  const centerFrequencies = new Float32Array(safeCount);
  const frequencyWeights = new Float32Array(safeCount);
  const sourceStarts = new Int32Array(safeCount);
  const sourceEnds = new Int32Array(safeCount);
  const segments = [[], [], []];
  let displayOffset = 0;

  for (let channelId = 0; channelId < sourceGroups.length; channelId += 1) {
    const sourceIndices = sourceGroups[channelId];
    const displayCount = displayCounts[channelId];
    if (!sourceIndices.length || !displayCount) continue;

    for (let localIndex = 0; localIndex < displayCount; localIndex += 1) {
      const outputIndex = displayOffset + localIndex;
      let from;
      let to;
      let centerHz;

      if (displayCount <= sourceIndices.length) {
        from = Math.floor(localIndex * sourceIndices.length / displayCount);
        to = Math.max(from + 1, Math.floor((localIndex + 1) * sourceIndices.length / displayCount));
        const first = sourceMap[sourceIndices[Math.min(sourceIndices.length - 1, from)]];
        const last = sourceMap[sourceIndices[Math.min(sourceIndices.length - 1, to - 1)]];
        centerHz = Math.sqrt(Math.max(1, first.lowHz) * Math.max(first.lowHz, last.highHz));
      } else {
        const position = ((localIndex + 0.5) / displayCount) * sourceIndices.length - 0.5;
        const left = Math.max(0, Math.min(sourceIndices.length - 1, Math.floor(position)));
        const right = Math.min(sourceIndices.length - 1, left + 1);
        const mix = clamp(position - Math.floor(position));
        from = Math.min(left, right);
        to = Math.max(left, right) + 1;
        const a = Math.max(1, sourceMap[sourceIndices[left]].centerHz);
        const b = Math.max(a, sourceMap[sourceIndices[right]].centerHz);
        centerHz = Math.exp(Math.log(a) * (1 - mix) + Math.log(b) * mix);
      }

      const firstSource = sourceIndices[Math.min(sourceIndices.length - 1, from)];
      const lastSource = sourceIndices[Math.min(sourceIndices.length - 1, to - 1)];
      sourceStarts[outputIndex] = firstSource;
      sourceEnds[outputIndex] = lastSource + 1;
      channelIds[outputIndex] = channelId;
      centerFrequencies[outputIndex] = centerHz;
      frequencyWeights[outputIndex] = getFrequencyWeight(centerHz);
    }

    const end = displayOffset + displayCount;
    segments[channelId].push({ start: displayOffset, end });
    displayOffset = end;
  }

  return {
    channelIds,
    centerFrequencies,
    frequencyWeights,
    sourceStarts,
    sourceEnds,
    segments
  };
}

export function createSpectrumChannelBuffers(count) {
  return CHANNEL_CONFIG.map((config) => ({
    ...config,
    raw: new Float32Array(count),
    rawPeaks: new Float32Array(count),
    smooth: new Float32Array(count),
    smoothPeaks: new Float32Array(count),
    current: new Float32Array(count),
    currentPeaks: new Float32Array(count),
    releaseState: new Uint8Array(count),
    releaseRest: new Float32Array(count),
    releaseCandidateTime: new Float32Array(count),
    peakReleaseState: new Uint8Array(count),
    peakReleaseRest: new Float32Array(count),
    peakReleaseCandidateTime: new Float32Array(count),
    coupled: new Float32Array(count),
    coupledPeaks: new Float32Array(count),
    targetHeights: new Float32Array(count),
    // Positive target-current delta captured before envelope update. Used to
    // gate beat bounce so residual falling bars are never pushed upward.
    riseDelta: new Float32Array(count),
    peakTargets: new Float32Array(count),
    scratchA: new Float32Array(count),
    scratchB: new Float32Array(count)
  }));
}

/** Route each bar into exactly one channel. Values are never added together. */
export function routeSpectrumChannels(rawLevels, rawPeaks, layout, channels) {
  for (const channel of channels) {
    channel.raw.fill(0);
    channel.rawPeaks.fill(0);
  }
  const length = Math.min(rawLevels?.length || 0, rawPeaks?.length || 0, layout?.channelIds?.length || 0);
  for (let index = 0; index < length; index += 1) {
    const channel = channels[layout.channelIds[index]];
    if (!channel) continue;
    channel.raw[index] = clamp(rawLevels[index] || 0);
    channel.rawPeaks[index] = clamp(rawPeaks[index] || 0);
  }
  return channels;
}

/** Gaussian smoothing confined to the supplied segments of one channel. */
export function smoothChannelSegments(input, output, scratchA, scratchB, segments, radius = waveSpreadRadius, passes = neighborSmoothPasses) {
  const length = Math.min(input?.length || 0, output?.length || 0, scratchA?.length || 0, scratchB?.length || 0);
  if (!length) return output;
  scratchA.set(input.subarray ? input.subarray(0, length) : Array.from(input).slice(0, length));
  let read = scratchA;
  let write = scratchB;
  const safeRadius = Math.max(1, Math.min(6, Math.floor(radius)));
  const kernel = getGaussianKernel(safeRadius);
  const passCount = Math.max(1, Math.min(4, Math.floor(passes) || neighborSmoothPasses));
  for (let pass = 0; pass < passCount; pass += 1) {
    for (const segment of segments || []) {
      const start = Math.max(0, segment.start);
      const end = Math.min(length, segment.end);
      for (let index = start; index < end; index += 1) {
        let sum = 0;
        for (let offset = -safeRadius; offset <= safeRadius; offset += 1) {
          const sampleIndex = Math.max(start, Math.min(end - 1, index + offset));
          sum += read[sampleIndex] * kernel[offset + safeRadius];
        }
        write[index] = sum;
      }
    }
    const swap = read;
    read = write;
    write = swap;
  }
  output.set(read.subarray(0, length));
  return output;
}

/** Frame-rate-independent attack and release with independent channel time constants. */
export function updateChannelEnvelope(current, target, deltaSeconds, attackSeconds, decaySeconds, snapThreshold = 0.0008) {
  const dt = clamp(deltaSeconds, 0.001, 0.12);
  const riseTau = Math.max(0.004, Number(attackSeconds) || 0.05);
  const fallTau = Math.max(0.02, Number(decaySeconds) || 0.25);
  const length = Math.min(current?.length || 0, target?.length || 0);
  for (let index = 0; index < length; index += 1) {
    const now = Math.max(0, current[index] || 0);
    const nextTarget = Math.max(0, target[index] || 0);
    const alpha = 1 - Math.exp(-dt / (nextTarget > now ? riseTau : fallTau));
    const next = now + (nextTarget - now) * alpha;
    current[index] = nextTarget <= snapThreshold && next <= snapThreshold ? 0 : next;
  }
  return current;
}

/**
 * Release a bar all the way to baseline before allowing another upward attack.
 * A decisive downward target transition latches the sample into a short,
 * frame-rate-independent fall. New FFT energy is remembered in `target`, but
 * cannot reverse that fall; it is admitted only after the zero snap and rest.
 * Small target fluctuations continue to use the ordinary envelope so a
 * sustained note does not repeatedly reset itself.
 */
export function updateFallToZeroEnvelope(
  current,
  target,
  releaseState,
  releaseRest,
  deltaSeconds,
  attackSeconds,
  decaySeconds,
  config = SPECTRUM_DSP_CONFIG.fallToZero,
  snapThreshold = SPECTRUM_DSP_CONFIG.zeroSnapThreshold,
  candidateTime = null
) {
  const dt = clamp(deltaSeconds, 0.001, 0.12);
  const riseTau = Math.max(0.004, Number(attackSeconds) || 0.05);
  const naturalFallTau = Math.max(0.02, Number(decaySeconds) || 0.25);
  const lockedFallTau = Math.max(0.018, naturalFallTau * config.decayMultiplier);
  const length = Math.min(
    current?.length || 0,
    target?.length || 0,
    releaseState?.length || 0,
    releaseRest?.length || 0
  );

  for (let index = 0; index < length; index += 1) {
    let now = Math.max(0, current[index] || 0);
    const nextTarget = Math.max(0, target[index] || 0);
    let state = releaseState[index] || 0;

    if (state === 2) {
      if (candidateTime) candidateTime[index] = 0;
      releaseRest[index] = Math.max(0, releaseRest[index] - dt);
      current[index] = 0;
      if (releaseRest[index] <= 0) releaseState[index] = 0;
      continue;
    }

    const decisiveDrop = now - nextTarget >= Math.max(config.minDropPx, now * config.dropRatio);
    if (state === 0 && now > config.zeroSnapPx) {
      if (candidateTime) {
        candidateTime[index] = decisiveDrop ? candidateTime[index] + dt : 0;
        if (candidateTime[index] >= (config.candidateSeconds || 0)) {
          state = 1;
          candidateTime[index] = 0;
        }
      } else if (decisiveDrop) {
        // Compatibility path for standalone callers without a timer buffer.
        state = 1;
      }
    } else if (candidateTime) {
      candidateTime[index] = 0;
    }

    if (state === 1) {
      now *= Math.exp(-dt / lockedFallTau);
      if (now <= config.zeroSnapPx) {
        now = 0;
        state = 2;
        releaseRest[index] = config.restSeconds;
      }
      current[index] = now;
      releaseState[index] = state;
      if (candidateTime) candidateTime[index] = 0;
      continue;
    }

    const alpha = 1 - Math.exp(-dt / (nextTarget > now ? riseTau : naturalFallTau));
    const next = now + (nextTarget - now) * alpha;
    current[index] = nextTarget <= snapThreshold && next <= snapThreshold ? 0 : next;
    releaseState[index] = 0;
  }
  return current;
}

function updateChannelHeightEnvelope(channel, target, deltaSeconds) {
  updateFallToZeroEnvelope(
    channel.current,
    target,
    channel.releaseState,
    channel.releaseRest,
    deltaSeconds,
    channel.attack,
    channel.decay,
    SPECTRUM_DSP_CONFIG.fallToZero,
    SPECTRUM_DSP_CONFIG.zeroSnapThreshold,
    channel.releaseCandidateTime
  );
}

/**
 * Smooth each frequency lane independently, animate its own height/peak
 * envelopes, then assemble a display row without cross-lane height mixing.
 * The renderer may draw one continuous trace over these values, but that
 * trace never feeds back into any bar's DSP state.
 */
export function buildSeparatedSpectrumTargets(cache, count, maxHeight, deltaSeconds, beatPulse = 0) {
  routeSpectrumChannels(cache.rawLevels, cache.rawPeaks, cache.layout, cache.channels);

  // Fixtures and older callers may provide a minimal cache; allocate the
  // presentation-only work buffers lazily without touching DSP lane state.
  for (const key of ['displayBlurHeights', 'displayBlurPeaks', 'displayScratchA', 'displayScratchB', 'contourHeights', 'contourPeakHeights']) {
    if (!(cache[key] instanceof Float32Array) || cache[key].length !== count) {
      cache[key] = new Float32Array(count);
    }
  }
  if (!Number.isFinite(cache.beatBounce)) cache.beatBounce = 0;
  const beatTarget = clamp(beatPulse || 0);
  const beatTau = beatTarget > cache.beatBounce
    ? SPECTRUM_DSP_CONFIG.beatBounceAttack
    : SPECTRUM_DSP_CONFIG.beatBounceRelease;
  const beatAlpha = 1 - Math.exp(-clamp(deltaSeconds, 0.001, 0.12) / Math.max(0.01, beatTau));
  cache.beatBounce = lerp(cache.beatBounce, beatTarget, beatAlpha);

  for (const channel of cache.channels) {
    const segments = cache.layout.segments[channel.id];

    // Spatial coupling is local to this channel's frequency segment(s).
    smoothChannelSegments(
      channel.raw,
      channel.smooth,
      channel.scratchA,
      channel.scratchB,
      segments,
      SPECTRUM_DSP_CONFIG.neighborSmoothRadius,
      SPECTRUM_DSP_CONFIG.neighborSmoothPasses
    );
    smoothChannelSegments(
      channel.rawPeaks,
      channel.smoothPeaks,
      channel.scratchA,
      channel.scratchB,
      segments,
      SPECTRUM_DSP_CONFIG.neighborSmoothRadius,
      SPECTRUM_DSP_CONFIG.neighborSmoothPasses
    );

    for (const segment of segments) {
      for (let index = segment.start; index < segment.end; index += 1) {
        const frequencyWeight = cache.layout.frequencyWeights[index];
        const level = clamp(channel.smooth[index] * frequencyWeight);
        const peak = clamp(channel.smoothPeaks[index] * frequencyWeight);
        channel.smooth[index] = level;
        channel.smoothPeaks[index] = Math.max(level, peak);

        const baseHeight = level > DYNAMIC_RANGE_FLOOR
          ? SPECTRUM_DSP_CONFIG.minBarHeight + Math.pow(level, SPECTRUM_DSP_CONFIG.dynamicRangePower) * maxHeight * 0.91
          : 0;
        const peakHeight = channel.smoothPeaks[index] > DYNAMIC_RANGE_FLOOR
          ? SPECTRUM_DSP_CONFIG.minBarHeight + Math.pow(channel.smoothPeaks[index], SPECTRUM_DSP_CONFIG.dynamicRangePower) * maxHeight * 0.89
          : 0;

        channel.targetHeights[index] = Math.min(maxHeight * 0.91, baseHeight);
        channel.peakTargets[index] = Math.min(maxHeight * 0.91, Math.max(baseHeight, peakHeight));
      }
    }

    // Capture only genuinely fresh upward motion before updating the envelope.
    // A new beat accent may enhance this rise, but cannot boost a bar that is
    // still above its current target and should therefore continue falling.
    for (const segment of segments) {
      for (let index = segment.start; index < segment.end; index += 1) {
        channel.riseDelta[index] = Math.max(0, channel.targetHeights[index] - channel.current[index]);
      }
    }

    // Height and peak envelopes are persistent but channel-private. When the
    // live body starts a decisive fall, force its historical peak cap into the
    // same release cycle; otherwise a stale peak hold could keep the crest up.
    updateChannelHeightEnvelope(channel, channel.targetHeights, deltaSeconds);
    for (const segment of segments) {
      for (let index = segment.start; index < segment.end; index += 1) {
        if (channel.releaseState[index] === 1 && channel.peakReleaseState[index] === 0) {
          channel.peakReleaseState[index] = 1;
          channel.peakReleaseRest[index] = 0;
          channel.peakReleaseCandidateTime[index] = 0;
        }
      }
    }
    updateFallToZeroEnvelope(
      channel.currentPeaks,
      channel.peakTargets,
      channel.peakReleaseState,
      channel.peakReleaseRest,
      deltaSeconds,
      channel.attack * 0.9,
      channel.decay * 0.68,
      SPECTRUM_DSP_CONFIG.fallToZero,
      SPECTRUM_DSP_CONFIG.zeroSnapThreshold,
      channel.peakReleaseCandidateTime
    );

    // A final low-strength coupling pass removes tiny staircase edges while
    // staying strictly inside each frequency lane. It does not touch another
    // channel's raw, target, current or peak arrays.
    smoothChannelSegments(
      channel.current,
      channel.coupled,
      channel.scratchA,
      channel.scratchB,
      segments,
      1,
      1
    );
    smoothChannelSegments(
      channel.currentPeaks,
      channel.coupledPeaks,
      channel.scratchA,
      channel.scratchB,
      segments,
      1,
      1
    );
    for (const segment of segments) {
      for (let index = segment.start; index < segment.end; index += 1) {
        const coupledHeight = channel.current[index] + (channel.coupled[index] - channel.current[index]) * 0.10;
        const coupledPeak = channel.currentPeaks[index] + (channel.coupledPeaks[index] - channel.currentPeaks[index]) * 0.08;
        channel.current[index] = coupledHeight <= SPECTRUM_DSP_CONFIG.zeroSnapThreshold ? 0 : coupledHeight;
        channel.currentPeaks[index] = coupledPeak <= SPECTRUM_DSP_CONFIG.zeroSnapThreshold ? 0 : coupledPeak;
      }
    }
  }

  // Assemble one ordered row by selecting each bar's owner. No addition,
  // shared accumulator or whole-row smoothing occurs at this stage.
  for (let index = 0; index < count; index += 1) {
    const channel = cache.channels[cache.layout.channelIds[index]];
    const level = channel.smooth[index];
    const peak = channel.smoothPeaks[index];
    const edgeFactor = waveEdgeFactor(index, count, SPECTRUM_DSP_CONFIG.edgeTaper);
    const laneBounceWeight = SPECTRUM_DSP_CONFIG.beatBounceLaneWeights[channel.id] || 0;
    const freshRise = channel.releaseState[index] === 0
      ? smoothstep(channel.riseDelta[index] / Math.max(4, SPECTRUM_DSP_CONFIG.beatBounceRiseGateHeight))
      : 0;
    const beatScale = 1 + cache.beatBounce * SPECTRUM_DSP_CONFIG.beatBounceStrength * laneBounceWeight * freshRise;
    const currentHeight = channel.current[index] * edgeFactor;
    const peakHeight = channel.currentPeaks[index] * edgeFactor;

    cache.levels[index] = level;
    cache.peaks[index] = peak;
    cache.shaped[index] = level * edgeFactor;
    cache.bassEnergy[index] = channel.id === CHANNEL_BASS ? level : 0;
    cache.midEnergy[index] = channel.id === CHANNEL_MID ? level : 0;
    cache.trebleEnergy[index] = channel.id === CHANNEL_TREBLE ? level : 0;
    cache.targetHeights[index] = channel.targetHeights[index] * edgeFactor;
    cache.peakTargets[index] = channel.peakTargets[index] * edgeFactor;
    cache.currentHeights[index] = currentHeight;
    cache.peakHeights[index] = peakHeight;
    // Beat bounce is a local multiplier on each bar's own channel envelope.
    // It adds a concise Trap Nation-style kick response without sharing audio
    // values or writing one lane into another lane's DSP buffers.
    cache.heights[index] = channel.current[index] * beatScale;
    cache.topHeights[index] = Math.max(
      channel.current[index] * beatScale,
      channel.currentPeaks[index] * (1 + cache.beatBounce * SPECTRUM_DSP_CONFIG.beatBounceStrength * laneBounceWeight * freshRise * 0.72)
    );
  }

  // Build one continuous presentation contour from the independent lane
  // outputs. This stronger coupling is strictly render-only: it is never
  // copied back into bass/mid/treble raw, target, current or peak buffers.
  applyPresentationContourCoupling(
    cache.heights,
    cache.displayBlurHeights,
    cache.displayScratchA,
    cache.displayScratchB,
    cache.layout.segments
  );
  applyPresentationContourCoupling(
    cache.topHeights,
    cache.displayBlurPeaks,
    cache.displayScratchA,
    cache.displayScratchB,
    cache.layout.segments
  );

  // A small second-order presentation envelope smooths the assembled row
  // across lane joins. Its release is deliberately faster than bass' own
  // channel release, so this layer removes jitter without making bars linger.
  updateChannelEnvelope(
    cache.contourHeights,
    cache.heights,
    deltaSeconds,
    SPECTRUM_DSP_CONFIG.contourAttack,
    SPECTRUM_DSP_CONFIG.contourDecay,
    SPECTRUM_DSP_CONFIG.zeroSnapThreshold
  );
  updateChannelEnvelope(
    cache.contourPeakHeights,
    cache.topHeights,
    deltaSeconds,
    SPECTRUM_DSP_CONFIG.contourAttack * 0.9,
    SPECTRUM_DSP_CONFIG.contourPeakDecay,
    SPECTRUM_DSP_CONFIG.zeroSnapThreshold
  );
  cache.heights.set(cache.contourHeights);
  cache.topHeights.set(cache.contourPeakHeights);

  // Reapply the outer taper after display coupling so the first/last columns
  // remain anchored at baseline. Activity follows the final visible contour,
  // not only the original lane's raw energy: bridge bars must actually render.
  for (let index = 0; index < count; index += 1) {
    const edgeFactor = waveEdgeFactor(index, count, SPECTRUM_DSP_CONFIG.edgeTaper);
    cache.heights[index] = Math.max(0, cache.heights[index] * edgeFactor);
    cache.topHeights[index] = Math.max(cache.heights[index], cache.topHeights[index] * edgeFactor);
    cache.active[index] = cache.heights[index] > 0.65 || cache.topHeights[index] > 0.85 ? 1 : 0;
  }

  return cache;
}

function roundedBar(ctx, x, y, width, height, radius) {
  if (height <= 0 || width <= 0) return;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
  else ctx.rect(x, y, width, height);
  ctx.fill();
}

function readBucket(values, start, end) {
  let squareSum = 0;
  let peak = 0;
  let samples = 0;
  for (let index = start; index < end; index += 1) {
    const value = clamp(values[index] || 0);
    squareSum += value * value;
    peak = Math.max(peak, value);
    samples += 1;
  }
  const rms = samples ? Math.sqrt(squareSum / samples) : 0;
  return rms * 0.70 + peak * 0.30;
}

function sampleColumn(values, index, layout) {
  const start = Math.max(0, Math.min(values.length, layout.sourceStarts[index]));
  const end = Math.max(start, Math.min(values.length, layout.sourceEnds[index]));
  if (end <= start) return 0;
  return readBucket(values, start, end);
}

function meanLaneLevel(values, segments) {
  let sum = 0;
  let count = 0;
  for (const segment of segments || []) {
    for (let index = segment.start; index < segment.end; index += 1) {
      sum += clamp(values[index] || 0);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

/**
 * Smooth audio-reactive palette/intensity values without changing the palette's
 * identity. The returned controls are renderer inputs, not DOM/CSS mutations.
 */
export function updateSpectrumColorMotion(cache, beatPulse = 0, deltaSeconds = 1 / 60) {
  const config = SPECTRUM_DSP_CONFIG;
  const motion = cache.colorMotion || (cache.colorMotion = {
    hueShift: 0, saturation: 1, brightness: 1, glow: 0,
    bass: 0, mid: 0, treble: 0
  });
  const segments = cache.layout?.segments || [[], [], []];
  const bass = meanLaneLevel(cache.shaped, segments[CHANNEL_BASS]);
  const mid = meanLaneLevel(cache.shaped, segments[CHANNEL_MID]);
  const treble = meanLaneLevel(cache.shaped, segments[CHANNEL_TREBLE]);
  const beat = clamp(beatPulse || 0);
  const overall = clamp(bass * 0.38 + mid * 0.40 + treble * 0.22);
  const strength = config.colorReactStrength;
  const targets = {
    hueShift: clamp((treble - bass) * config.maxHueShiftDeg * strength + beat * 1.2 * strength,
      -config.maxHueShiftDeg, config.maxHueShiftDeg),
    saturation: 1 + clamp((overall * 0.65 + beat * 0.35) * 0.16 * strength, 0, 0.10),
    brightness: 1 + clamp((overall * 0.08 + beat * 0.06) * strength, 0, 0.08),
    glow: clamp((overall * 0.58 + beat * 0.42) * strength, 0, 1),
    bass,
    mid,
    treble
  };
  const dt = clamp(deltaSeconds, 0, 0.12);
  const alpha = 1 - Math.exp(-dt / Math.max(0.03, config.colorSmoothTime));
  for (const key of Object.keys(targets)) {
    motion[key] = lerp(motion[key], targets[key], alpha);
  }
  return motion;
}

function hexToHsl(hex) {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (delta > 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((hue / 60) % 2 - 1));
  const m = l - c * 0.5;
  let rgb;
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return `#${rgb.map((value) => Math.round((value + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

function reactPaletteColor(hex, motion) {
  const [h, s, l] = hexToHsl(hex);
  const shiftedLightness = clamp(l * motion.brightness, 0.02, 0.98);
  return hslToHex(
    h + motion.hueShift,
    clamp(s * motion.saturation, 0, 1),
    shiftedLightness
  );
}

/**
 * Spectrum levels in [0, 1], one per bar, on a log frequency axis. `gain.peakDb`
 * is the auto-gain reference: it jumps to a louder frame and releases slowly.
 */
export function readSpectrumLevels(dbData, sampleRate, output, gain, deltaSeconds, sensitivity = DEFAULTS.sensitivity) {
  const count = output.length;
  if (!dbData?.length) {
    output.fill(0);
    return output;
  }
  const binHz = (Number(sampleRate) || 48000) / (dbData.length * 2);
  const ratio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
  const binDb = (bin) => {
    const db = dbData[Math.max(1, Math.min(dbData.length - 1, bin))];
    return Number.isFinite(db) ? db : -200;
  };
  let frameMax = -200;
  for (let index = 0; index < count; index += 1) {
    const low = SPECTRUM_MIN_HZ * Math.pow(ratio, index / count) / binHz;
    const high = SPECTRUM_MIN_HZ * Math.pow(ratio, (index + 1) / count) / binHz;
    const center = Math.sqrt(low * high);
    let db = -200;
    if (high - low < 1) {
      // Bars narrower than one bin interpolate, so the bass does not form stairs.
      const bin = Math.floor(center);
      db = lerp(binDb(bin), binDb(bin + 1), center - bin);
    } else {
      for (let bin = Math.round(low); bin < Math.round(high); bin += 1) db = Math.max(db, binDb(bin));
    }
    db += Math.max(TILT_MIN_DB, TILT_DB_PER_OCTAVE * Math.log2(center * binHz / 1000));
    output[index] = db;
    frameMax = Math.max(frameMax, db);
  }
  gain.peakDb = Math.max(MIN_CEILING_DB, frameMax, gain.peakDb - PEAK_RELEASE_DB_PER_SECOND * deltaSeconds);
  const offset = 20 * Math.log10(clamp(sensitivity, 0.5, 2.5) / DEFAULTS.sensitivity);
  const floorDb = gain.peakDb - DYNAMIC_WINDOW_DB;
  for (let index = 0; index < count; index += 1) {
    output[index] = Math.pow(clamp((output[index] + offset - floorDb) / DYNAMIC_WINDOW_DB), PUNCH_CURVE);
  }
  return output;
}

/** Monstercat filter: every peak spreads to its neighbours, dividing per bar. */
export function applyMonstercatFilter(values, spread = MONSTERCAT_SPREAD) {
  for (let index = 1; index < values.length; index += 1) {
    values[index] = Math.max(values[index], values[index - 1] / spread);
  }
  for (let index = values.length - 2; index >= 0; index -= 1) {
    values[index] = Math.max(values[index], values[index + 1] / spread);
  }
  return values;
}

/**
 * Critically damped spring per bar: velocity stays continuous, so there are no
 * jerks. Exact solution, therefore independent of the frame rate.
 */
export function updateBarMotion(heights, velocities, targets, deltaSeconds) {
  const dt = clamp(deltaSeconds, 0.001, 0.12);
  for (let index = 0; index < heights.length; index += 1) {
    const stiffness = targets[index] > heights[index] ? RISE_STIFFNESS : FALL_STIFFNESS;
    const offset = heights[index] - targets[index];
    const decay = Math.exp(-stiffness * dt);
    const step = (velocities[index] + stiffness * offset) * dt;
    velocities[index] = (velocities[index] - stiffness * step) * decay;
    heights[index] = Math.max(0, targets[index] + (offset + step) * decay);
  }
  return heights;
}

/** Persistent motion state for `count` bars; shared by the Spectrum and Heart modes. */
export function createBarState(count) {
  return {
    count,
    targets: new Float32Array(count),
    heights: new Float32Array(count),
    velocities: new Float32Array(count),
    scratchA: new Float32Array(count),
    scratchB: new Float32Array(count),
    gain: { peakDb: MIN_CEILING_DB },
    bass: 0,
    bassFloor: 0,
    kick: 0
  };
}

/** Advance one frame: `heights` follow the music, `kick` flashes on bass onsets. */
export function updateBarState(bars, state, deltaSeconds) {
  const { count, targets } = bars;
  const dt = clamp(deltaSeconds, 0.001, 0.12);
  readSpectrumLevels(state.spectrumDb, state.sampleRate, targets, bars.gain, dt, state.settings?.sensitivity);

  // Bass is roughly the first quarter of the log axis, below 150 Hz.
  let bassTarget = 0;
  for (let index = 0; index < Math.max(1, Math.round(count * 0.25)); index += 1) bassTarget = Math.max(bassTarget, targets[index]);
  bars.bass += (bassTarget - bars.bass) * (1 - Math.exp(-dt / (bassTarget > bars.bass ? 0.02 : 0.2)));
  // A kick is bass rising above its own recent average.
  bars.kick = Math.max(clamp((bassTarget - bars.bassFloor) * KICK_SENSITIVITY), bars.kick * Math.exp(-dt / KICK_DECAY_SECONDS));
  bars.bassFloor += (bassTarget - bars.bassFloor) * (1 - Math.exp(-dt / 0.25));

  smoothWaveField(targets, targets, bars.scratchA, bars.scratchB, 1, NEIGHBOUR_SMOOTH_PASSES);
  // The same spread looks right at any density when it is defined per 64 bars.
  applyMonstercatFilter(targets, Math.pow(MONSTERCAT_SPREAD, 64 / count));
  updateBarMotion(bars.heights, bars.velocities, targets, dt);
  return bars;
}

function getDisplayCache(state, count) {
  let cache = displayCache.get(state);
  if (!cache || cache.count !== count) {
    cache = createBarState(count);
    cache.particles = Array.from({ length: MAX_PARTICLES }, () => ({
      x: Math.random(), y: Math.random(), speed: 0.4 + Math.random() * 0.6
    }));
    displayCache.set(state, cache);
  }
  return cache;
}

/** Stage light above each bar plus a soft halo around it, both flashing on kicks. */
function drawColumnGlow(ctx, heights, kick, start, barWidth, gap, baseline, maxHeight, color) {
  ctx.globalCompositeOperation = "lighter";
  for (let index = 0; index < heights.length; index += 1) {
    const level = heights[index];
    if (level < 0.06) continue;
    const left = start + index * (barWidth + gap);
    const size = level * maxHeight;
    const top = baseline - size;

    const reach = size * (0.35 + kick * 0.35);
    const beam = ctx.createLinearGradient(0, top - reach, 0, top);
    beam.addColorStop(0, "rgba(255,150,215,0)");
    beam.addColorStop(1, "rgba(255,185,232,1)");
    ctx.fillStyle = beam;
    ctx.globalAlpha = clamp(level * (0.1 + kick * 0.35));
    ctx.fillRect(left, top - reach, barWidth, reach);

    // Halos only on the taller bars: they are the costly part of the glow.
    if (level < 0.15) continue;
    ctx.fillStyle = color;
    ctx.globalAlpha = clamp(level * (0.1 + kick * 0.4));
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(left - 7, top - 7, barWidth + 14, size + 7, 11);
    else ctx.rect(left - 7, top - 7, barWidth + 14, size + 7);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
}

/** One path for a whole row, so the glow is rendered once instead of per bar. */
function traceBarRow(ctx, count, x, barWidth, gap, barTop, barHeight, radius) {
  ctx.beginPath();
  for (let index = 0; index < count; index += 1) {
    const left = x + index * (barWidth + gap);
    if (typeof ctx.roundRect === "function") ctx.roundRect(left, barTop(index), barWidth, barHeight(index), radius);
    else ctx.rect(left, barTop(index), barWidth, barHeight(index));
  }
}

export function drawSpectrum(ctx, state, _time = 0, deltaSeconds = 1 / 48) {
  const width = Math.max(1, state.width || 1);
  const height = Math.max(1, state.height || 1);
  const total = width * 0.955;
  const requested = Number(state.settings?.spectrumBars) || DEFAULTS.spectrumBars;
  const maxByWidth = Math.max(24, Math.floor(total / 1.55));
  const count = Math.max(16, Math.min(MAX_DISPLAY_COLUMNS, maxByWidth, requested));
  const gap = clamp(total / (count * 4.2), 0.55, 5);
  const barWidth = Math.max(0.72, (total - gap * (count - 1)) / count);
  const drawnWidth = count * barWidth + (count - 1) * gap;
  const start = (width - drawnWidth) * 0.5;
  const baseline = height * 0.765;
  const maxHeight = Math.min(440, height * 0.55);
  const cache = getDisplayCache(state, count);
  const dt = clamp(deltaSeconds, 0.001, 0.12);

  updateBarState(cache, state, dt);
  const { bass, kick } = cache;

  const motion = { hueShift: -bass * 3, saturation: 1, brightness: 1 + bass * 0.06 };
  const color = ctx.createLinearGradient(start, 0, start + drawnWidth, 0);
  const paletteStops = [
    [0, "#ff5eaa"], [0.16, "#ff82ba"], [0.34, "#fa79ce"],
    [0.52, "#df83ee"], [0.70, "#b58cff"],
    [0.86, "#dc9bff"], [1, "#ffd0e7"]
  ];
  for (const [offset, hex] of paletteStops) color.addColorStop(offset, reactPaletteColor(hex, motion));
  const glowColor = reactPaletteColor("#ff3fa8", motion);

  const barPixels = (index) => Math.max(MIN_BAR_HEIGHT, cache.heights[index] * maxHeight);
  const radius = Math.min(6, barWidth * 0.45);
  const corners = [radius, radius, 0, 0];

  ctx.save();

  const bloom = ctx.createRadialGradient(width * 0.5, baseline, 0, width * 0.5, baseline, Math.max(1, width * (0.34 + bass * 0.18)));
  bloom.addColorStop(0, `rgba(255,78,157,${0.03 + bass * 0.17})`);
  bloom.addColorStop(1, "rgba(255,78,157,0)");
  const glow = state.settings?.glow || "full";
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = bloom;
  if (glow === "full") ctx.fillRect(0, 0, width, height);

  // Rising sparks: faster and brighter on bass, still while there is no signal.
  const quality = QUALITY[state.settings?.quality] || QUALITY.balanced;
  ctx.fillStyle = "rgba(255,214,236,1)";
  for (let index = 0; index < Math.min(MAX_PARTICLES, quality.particles * 3); index += 1) {
    const particle = cache.particles[index];
    particle.y += dt * particle.speed * (bass > 0.02 ? 0.08 + bass * bass * 0.9 : 0);
    if (particle.y >= 1) {
      particle.y -= 1;
      particle.x = Math.random();
    }
    const size = 1 + particle.speed * 1.6 + bass * 1.4;
    ctx.globalAlpha = clamp((1 - particle.y) * bass * 0.6);
    ctx.fillRect(particle.x * width, baseline - particle.y * maxHeight * 1.2, size, size);
  }
  ctx.globalCompositeOperation = "source-over";

  ctx.globalAlpha = 0.2 + bass * 0.3;
  ctx.fillStyle = "rgba(255,199,225,.9)";
  ctx.fillRect(start, baseline, drawnWidth, 1);

  // Solid bars with one bass-reactive shadow bloom.
  const blur = MIN_GLOW + (MAX_GLOW - MIN_GLOW) * Math.max(bass * 0.5, kick);
  if (glow === "light") {
    for (let index = 0; index < count; index += 1) {
      const size = barPixels(index);
      if (size <= MIN_BAR_HEIGHT) continue;
      stampColumnGlow(ctx, start + index * (barWidth + gap), baseline - size, barWidth, size, 0.35 + kick * 0.5);
    }
  }
  paintWithGlow(ctx, width, height, glow === "full", (target, blurScale) => {
    // Beams and halos are soft, so they only go into the low-resolution glow layer.
    if (blurScale) drawColumnGlow(target, cache.heights, kick, start, barWidth, gap, baseline, maxHeight, color);
    traceBarRow(target, count, start, barWidth, gap, (index) => baseline - barPixels(index), barPixels, corners);
    target.fillStyle = color;
    target.globalAlpha = 0.86;
    target.shadowColor = glowColor;
    target.shadowBlur = blur * blurScale;
    target.fill();
    target.shadowBlur = 0;
  });

  const sheen = ctx.createLinearGradient(0, baseline - maxHeight, 0, baseline);
  sheen.addColorStop(0, "rgba(255,255,255,.55)");
  sheen.addColorStop(0.5, "rgba(255,255,255,.12)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.globalAlpha = 0.2;
  ctx.fill();

  // Lit tips: a short white fade inside the top of each bar.
  ctx.globalAlpha = 1;
  for (let index = 0; index < count; index += 1) {
    const size = barPixels(index);
    if (size <= MIN_BAR_HEIGHT) continue;
    const top = baseline - size;
    const tip = Math.min(size, 34);
    const light = ctx.createLinearGradient(0, top, 0, top + tip);
    light.addColorStop(0, "rgba(255,246,251,.45)");
    light.addColorStop(1, "rgba(255,246,251,0)");
    ctx.fillStyle = light;
    ctx.beginPath();
    const left = start + index * (barWidth + gap);
    if (typeof ctx.roundRect === "function") ctx.roundRect(left, top, barWidth, tip, corners);
    else ctx.rect(left, top, barWidth, tip);
    ctx.fill();
  }

  traceBarRow(ctx, count, start, barWidth, gap, () => baseline + 4, (index) => Math.min(32, barPixels(index) * 0.18), [0, 0, radius, radius]);
  const reflection = ctx.createLinearGradient(0, baseline + 4, 0, baseline + 36);
  reflection.addColorStop(0, "rgba(255,145,202,.3)");
  reflection.addColorStop(1, "rgba(255,145,202,0)");
  ctx.fillStyle = reflection;
  ctx.globalAlpha = 0.7;
  ctx.fill();

  ctx.restore();
  // Do not leak the blur state into the rest of the canvas render pipeline.
  ctx.shadowBlur = 0;
  return count;
}

/** Exponential peak-cap decay measured in seconds, independent of render FPS. */
export function updateSpectrumPeakHold(current, peaks, deltaSeconds = 1 / 48, decayPerSecond = peakHoldDecayPerSecond, snapThreshold = zeroSnapThreshold) {
  const retention = Math.exp(-Math.max(0, deltaSeconds) * Math.max(0, decayPerSecond));
  for (let index = 0; index < current.length; index += 1) {
    const value = clamp(current[index]);
    const held = clamp(peaks[index]);
    // A new hit replaces the cap only when it is higher; otherwise it blends
    // into the existing exponential release rather than restarting/resetting it.
    const next = value >= held ? value : Math.max(value, held * retention);
    peaks[index] = next <= snapThreshold ? 0 : next;
  }
  return peaks;
}
