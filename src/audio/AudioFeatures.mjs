/* SPDX-License-Identifier: GPL-3.0-only */
import { clamp } from "../core/config.mjs";

/**
 * Monstercat-style DSP tuning profile.
 * These public-facing values mirror the original skin's documented defaults
 * where possible; the browser renderer implements the response physics locally.
 */
export const ANALYSER_FFT_SIZE = 4096;
export const BAR_COUNT = 128;
export const ATTACK_SPEED = 0.78;
export const DECAY_SPEED = 0.20;
export const SMOOTHING_PASSES = 2;
export const BASS_BOOST = 1.22;
export const MIN_FREQ = 20;
export const MAX_FREQ = 16000;
export const DYNAMIC_RANGE_POWER = 1.38;
export const MIN_BAR_HEIGHT = 2.8;

/**
 * Three macro bands used by the procedural Frost-style Spectrum renderer.
 * Values are perceptually normalized dB amplitudes in [0, 1]; the high end is
 * intentionally excluded so hats/noise cannot fragment the generated wave.
 */
export const MACRO_ENERGY_RANGES = Object.freeze({
  bass: Object.freeze([20, 140]),
  mid: Object.freeze([200, 2200]),
  overall: Object.freeze([20, 2200])
});
export const MACRO_ENERGY_FLOOR_DB = -90;
export const MACRO_ENERGY_CEILING_DB = -24;

export function extractMacroEnergies(
  dbData,
  sampleRate,
  fftSize,
  output = new Float32Array(3),
  sensitivity = 1
) {
  const binHz = Math.max(1, (Number(sampleRate) || 48000) / Math.max(2, Number(fftSize) || ANALYSER_FFT_SIZE));
  const sensitivityDb = 20 * Math.log10(clamp(Number(sensitivity) || 1, 0.5, 2.5));
  const sums = [0, 0, 0];
  const counts = [0, 0, 0];
  const maximumBin = Math.min(dbData?.length || 0, Math.ceil(2200 / binHz) + 1);

  for (let bin = 1; bin < maximumBin; bin += 1) {
    const frequency = bin * binHz;
    const db = Number(dbData[bin]);
    const normalized = Number.isFinite(db)
      ? clamp((db + sensitivityDb - MACRO_ENERGY_FLOOR_DB) / (MACRO_ENERGY_CEILING_DB - MACRO_ENERGY_FLOOR_DB))
      : 0;

    if (frequency >= MACRO_ENERGY_RANGES.bass[0] && frequency <= MACRO_ENERGY_RANGES.bass[1]) {
      sums[0] += normalized;
      counts[0] += 1;
    }
    if (frequency >= MACRO_ENERGY_RANGES.mid[0] && frequency <= MACRO_ENERGY_RANGES.mid[1]) {
      sums[1] += normalized;
      counts[1] += 1;
    }
    if (frequency >= MACRO_ENERGY_RANGES.overall[0] && frequency <= MACRO_ENERGY_RANGES.overall[1]) {
      sums[2] += normalized;
      counts[2] += 1;
    }
  }

  for (let index = 0; index < 3; index += 1) {
    output[index] = counts[index] ? clamp(sums[index] / counts[index]) : 0;
  }
  return output;
}

// Bass + warm low-mid trigger band for the two-phase right-rise motion.
export const lowBandMinHz = 40;
export const lowBandMaxHz = 360;
export const lowMidWeight = 0.64;
export const triggerSensitivity = 1.12;

export const MIN_ANALYSIS_HZ = MIN_FREQ;
export const MAX_ANALYSIS_HZ = MAX_FREQ;
export const SPECTRUM_FLOOR_DB = -92;
export const SPECTRUM_RANGE_DB = 54;
export const GAUSSIAN_KERNEL = Object.freeze([0.1, 0.25, 0.3, 0.25, 0.1]);
export const EDGE_TAPER = Object.freeze([0.42, 0.68, 0.88]);
const BASS_EDGE_HZ = 250;
const MID_EDGE_HZ = 4000;
const TREBLE_FLOOR_GAIN = 0.88;

/**
 * Generate piecewise-logarithmic bands with a bass-heavy bar allocation:
 * approximately 33% for 20–250 Hz, 40% for 250–4000 Hz, and 27% for
 * 4000–16000 Hz. The split makes kick/bass fundamentals occupy visible width
 * without linearly over-allocating the treble.
 */
export function createLogBandMap(count, sampleRate, fftSize, binCount, minHz = MIN_FREQ, maxHz = MAX_FREQ) {
  const safeCount = Math.max(3, Math.floor(Number(count) || BAR_COUNT));
  const safeRate = Math.max(8000, Number(sampleRate) || 48000);
  const safeFft = Math.max(2, Number(fftSize) || ANALYSER_FFT_SIZE);
  const safeBinCount = Math.max(2, Math.floor(Number(binCount) || safeFft / 2));
  const binHz = safeRate / safeFft;
  const nyquist = safeRate * 0.5;
  const low = Math.max(binHz, Math.min(Math.max(1, minHz), nyquist * 0.5));
  const high = Math.max(low * 1.01, Math.min(maxHz, nyquist));
  const firstSplit = Math.min(high, Math.max(low * 1.01, BASS_EDGE_HZ));
  const secondSplit = Math.min(high, Math.max(firstSplit * 1.01, MID_EDGE_HZ));

  let bassCount = Math.max(1, Math.round(safeCount * 0.33));
  let midCount = Math.max(1, Math.round(safeCount * 0.40));
  let highCount = Math.max(1, safeCount - bassCount - midCount);
  while (bassCount + midCount + highCount > safeCount) {
    if (midCount > 1) midCount -= 1;
    else if (bassCount > 1) bassCount -= 1;
    else highCount -= 1;
  }
  while (bassCount + midCount + highCount < safeCount) highCount += 1;

  const ranges = [
    { startHz: low, endHz: firstSplit, count: bassCount },
    { startHz: firstSplit, endHz: secondSplit, count: midCount },
    { startHz: secondSplit, endHz: high, count: highCount }
  ];
  const map = [];
  for (const range of ranges) {
    const rangeLow = Math.max(low, range.startHz);
    const rangeHigh = Math.max(rangeLow * 1.0001, range.endHz);
    const ratio = Math.pow(rangeHigh / rangeLow, 1 / range.count);
    for (let index = 0; index < range.count; index += 1) {
      const lowHz = rangeLow * Math.pow(ratio, index);
      const highHz = index === range.count - 1 ? rangeHigh : rangeLow * Math.pow(ratio, index + 1);
      let start = Math.max(1, Math.min(safeBinCount - 1, Math.floor(lowHz / binHz)));
      let end = Math.max(start + 1, Math.min(safeBinCount, Math.ceil(highHz / binHz)));
      if (end <= start) {
        const nearest = Math.max(1, Math.min(safeBinCount - 1, Math.round(Math.sqrt(lowHz * highHz) / binHz)));
        start = nearest;
        end = nearest + 1;
      }
      map.push({ start, end, lowHz, highHz, centerHz: Math.sqrt(lowHz * highHz) });
    }
  }
  return map;
}

/**
 * Convert AnalyserNode dBFS bins to a perceptual envelope. Bass receives a
 * restrained gain lift; treble is gently attenuated so hats and upper harmonics
 * remain crisp without dominating the visual field.
 */
export function normalizeFrequencyData(dbData, magnitude, sampleRate = 48000, fftSize = ANALYSER_FFT_SIZE, sensitivity = 1.35) {
  const binHz = Math.max(1, sampleRate / Math.max(2, fftSize));
  const sensitivityDb = 20 * Math.log10(clamp(sensitivity, 0.5, 2.5));
  for (let bin = 0; bin < dbData.length; bin += 1) {
    const db = dbData[bin];
    if (!Number.isFinite(db) || db <= -98.5) {
      magnitude[bin] = 0;
      continue;
    }
    const frequency = bin * binHz;
    const bassGain = frequency <= BASS_EDGE_HZ ? BASS_BOOST : 1;
    const trebleProgress = clamp((frequency - 6000) / Math.max(1, MAX_FREQ - 6000));
    const trebleGain = 1 - (1 - TREBLE_FLOOR_GAIN) * trebleProgress;
    const frequencyGain = frequency < BASS_EDGE_HZ ? bassGain : trebleGain;
    const adjustedDb = db + sensitivityDb + 20 * Math.log10(Math.max(0.01, frequencyGain));
    const normalized = clamp((adjustedDb - SPECTRUM_FLOOR_DB) / SPECTRUM_RANGE_DB);
    const gated = normalized > 0.035 ? (normalized - 0.035) / 0.965 : 0;
    magnitude[bin] = gated;
  }
  return magnitude;
}

/**
 * Aggregate each frequency region from its actual FFT bins, then apply a
 * perceptual power curve. Narrow peaks remain legible without letting the
 * background noise floor lift the whole spectrum.
 */
export function fillLogSpectrumTargets(magnitude, target, bandMap) {
  for (let index = 0; index < target.length; index += 1) {
    const band = bandMap[index];
    let sumSquares = 0;
    let peak = 0;
    let samples = 0;
    for (let bin = band.start; bin < band.end && bin < magnitude.length; bin += 1) {
      const value = clamp(magnitude[bin] || 0);
      sumSquares += value * value;
      peak = Math.max(peak, value);
      samples += 1;
    }
    const rms = samples ? Math.sqrt(sumSquares / samples) : 0;
    const blended = rms * 0.54 + peak * 0.46;
    const gated = blended > 0.008 ? (blended - 0.008) / 0.992 : 0;
    target[index] = clamp(gated);
  }
  return target;
}

/**
 * Two-pass 5-tap Gaussian spatial smoothing for Monstercat-like rolling hills.
 * Display-edge tapering is applied later, after the chosen visible bar count is
 * interpolated. All scratch arrays are supplied to avoid render-loop allocation.
 */
export function smoothSpectrumSpatial(input, output, scratchA, scratchB, passes = SMOOTHING_PASSES) {
  const length = Math.min(input?.length || 0, output?.length || 0, scratchA?.length || 0, scratchB?.length || 0);
  if (!length) return output;
  scratchA.set(input.subarray ? input.subarray(0, length) : Array.from(input).slice(0, length));
  let read = scratchA;
  let write = scratchB;
  const passCount = Math.max(1, Math.min(3, Math.floor(passes) || SMOOTHING_PASSES));
  for (let pass = 0; pass < passCount; pass += 1) {
    for (let index = 0; index < length; index += 1) {
      let sum = 0;
      for (let offset = -2; offset <= 2; offset += 1) {
        const sampleIndex = Math.max(0, Math.min(length - 1, index + offset));
        sum += read[sampleIndex] * GAUSSIAN_KERNEL[offset + 2];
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

/** Taper three displayed columns at each edge after density interpolation. */
export function taperSpectrumEdges(values, edgeTaper = EDGE_TAPER) {
  const length = values?.length || 0;
  for (let index = 0; index < Math.min(edgeTaper.length, Math.floor(length / 2)); index += 1) {
    values[index] *= edgeTaper[index];
    values[length - 1 - index] *= edgeTaper[index];
  }
  return values;
}

/** Three-frame temporal averaging analogous to Monstercat AverageSize=3. */
export function averageSpectrumFrames(input, output, previous1, previous2) {
  for (let i = 0; i < input.length; i += 1) {
    output[i] = input[i] * 0.62 + (previous1[i] || 0) * 0.25 + (previous2[i] || 0) * 0.13;
  }
  previous2.set(previous1);
  previous1.set(input);
  return output;
}

/**
 * Frame-rate-independent asymmetric interpolation. At 60 FPS the envelope
 * moves 78% toward a rising target and 20% toward a falling target per frame.
 */
export function smoothSpectrumEnvelope(current, target, deltaSeconds, attackSpeed = ATTACK_SPEED, decaySpeed = DECAY_SPEED) {
  const dt = clamp(deltaSeconds, 0.001, 0.12);
  const attackAlpha = 1 - Math.pow(1 - clamp(attackSpeed, 0.001, 0.999), dt * 60);
  const decayAlpha = 1 - Math.pow(1 - clamp(decaySpeed, 0.001, 0.999), dt * 60);
  for (let i = 0; i < current.length; i += 1) {
    const rising = target[i] > current[i];
    const alpha = rising ? attackAlpha : decayAlpha;
    current[i] += (target[i] - current[i]) * alpha;
  }
  return current;
}

/**
 * Measure low-frequency energy and positive spectral change separately from
 * the full-band beat detector. This lets the renderer react to a bass onset
 * instead of treating every treble transient as a kick.
 */
export const BASS_SOURCE_BAND_COUNT = 63;
// The first 55 logarithmic source bands cover approximately 20–180 Hz.
export const BASS_IMPULSE_BAND_COUNT = 55;

/**
 * Measure bass energy and detect a transient against both the previous frame
 * and a short-term energy floor. The optional detectorState is a tiny mutable
 * accumulator: { average }. A numeric third argument remains supported as a
 * legacy band-count override.
 */
export function measureBassTransient(spectrum, previousBass, detectorState = null, deltaSeconds = 1 / 60) {
  let bandCount = BASS_IMPULSE_BAND_COUNT;
  if (Number.isFinite(detectorState)) {
    bandCount = Math.max(1, Math.floor(detectorState));
    detectorState = null;
  }
  const count = Math.max(0, Math.min(bandCount, spectrum?.length || 0, previousBass?.length || 0));
  if (!count) return { energy: 0, flux: 0, average: 0, impulse: 0 };

  let squareSum = 0;
  let positiveFlux = 0;
  for (let index = 0; index < count; index += 1) {
    const value = clamp(spectrum[index] || 0);
    const previous = clamp(previousBass[index] || 0);
    squareSum += value * value;
    positiveFlux += Math.max(0, value - previous);
    previousBass[index] = value;
  }

  const energy = Math.sqrt(squareSum / count);
  const flux = positiveFlux / count;
  const average = detectorState && Number.isFinite(detectorState.average)
    ? Math.max(0, detectorState.average)
    : 0;
  // A hit must rise above the recent bass bed; spectral flux keeps sharp kicks
  // responsive even when the track already contains sustained low end.
  const relativeRise = Math.max(0, energy - average * 1.12);
  const impulse = flux > 0.0015
    ? clamp(relativeRise * 0.45 + flux * 0.80 - 0.012)
    : 0;

  if (detectorState && typeof detectorState === "object") {
    const dt = clamp(deltaSeconds, 0.001, 0.12);
    const averageAlpha = 1 - Math.exp(-dt / 0.24);
    detectorState.average = average + (energy - average) * averageAlpha;
  }

  return { energy, flux, average, impulse };
}

/**
 * Measure the weighted 40–360 Hz bass / warm-low-mid body from the measured
 * logarithmic spectrum. Sub-bass and bass (<= 180 Hz) retain full weight;
 * upper low-mids are gently weighted down to avoid vocal-body false triggers.
 * A 300 ms local average and higher relative-rise gate suit melodic tracks.
 * The energy floor and positive spectral flux work together so sustained notes
 * do not keep retriggering the right-side crest.
 */
export function measureWarmLowMidTransient(
  spectrum,
  previousSpectrum,
  detectorState = null,
  deltaSeconds = 1 / 60,
  bandMap = null,
  minHz = lowBandMinHz,
  maxHz = lowBandMaxHz,
  midWeight = lowMidWeight,
  sensitivity = triggerSensitivity
) {
  const length = Math.min(spectrum?.length || 0, previousSpectrum?.length || 0, bandMap?.length || 0);
  if (!length) return { energy: 0, flux: 0, average: 0, impulse: 0, selectedBands: 0 };

  const safeMin = Math.max(20, Number(minHz) || lowBandMinHz);
  const safeMax = Math.max(safeMin + 1, Number(maxHz) || lowBandMaxHz);
  const safeMidWeight = clamp(midWeight, 0.1, 1.5);
  let weightedSquares = 0;
  let weightedFlux = 0;
  let totalWeight = 0;
  let selectedBands = 0;

  for (let index = 0; index < length; index += 1) {
    const value = clamp(spectrum[index] || 0);
    const previous = clamp(previousSpectrum[index] || 0);
    previousSpectrum[index] = value;

    const band = bandMap[index];
    if (!band) continue;
    const overlapLow = Math.max(safeMin, band.lowHz);
    const overlapHigh = Math.min(safeMax, band.highHz);
    if (!(overlapHigh > overlapLow)) continue;

    // Weight by the portion of this logarithmic band that overlaps the
    // requested trigger region, then bias the 180–360 Hz low-mid body down.
    const fullLogWidth = Math.max(1e-6, Math.log(Math.max(1.0001, band.highHz / band.lowHz)));
    const overlapRatio = clamp(Math.log(overlapHigh / overlapLow) / fullLogWidth);
    const centerHz = Math.sqrt(overlapLow * overlapHigh);
    const regionalWeight = centerHz <= 180 ? 1 : safeMidWeight;
    const weight = overlapRatio * regionalWeight;
    if (weight <= 0) continue;

    weightedSquares += value * value * weight;
    weightedFlux += Math.max(0, value - previous) * weight;
    totalWeight += weight;
    selectedBands += 1;
  }

  if (totalWeight <= 0) return { energy: 0, flux: 0, average: 0, impulse: 0, selectedBands: 0 };

  const energy = Math.sqrt(weightedSquares / totalWeight);
  const flux = weightedFlux / totalWeight;
  const average = detectorState && Number.isFinite(detectorState.average)
    ? Math.max(0, detectorState.average)
    : 0;
  const relativeRise = Math.max(0, energy - average * 1.14);
  const rawImpulse = flux > 0.0010
    ? Math.max(0, relativeRise * 0.58 + flux * 0.88 - 0.0065)
    : 0;
  const impulse = clamp(rawImpulse * clamp(sensitivity, 0.5, 2.0));

  if (detectorState && typeof detectorState === "object") {
    const dt = clamp(deltaSeconds, 0.001, 0.12);
    const averageAlpha = 1 - Math.exp(-dt / 0.30);
    detectorState.average = average + (energy - average) * averageAlpha;
  }

  return { energy, flux, average, impulse, selectedBands };
}

/** Time-domain and spectral descriptors for beat/heart response, not UI readouts. */
export function extractAudioFeatures(timeDomain, magnitude, previousMagnitude, waveform, sampleRate) {
  let squareSum = 0;
  let peak = 0;
  let crossings = 0;
  let previousSample = 0;
  const floatInput = timeDomain instanceof Float32Array;
  for (let i = 0; i < timeDomain.length; i += 1) {
    const sample = floatInput ? clamp(timeDomain[i], -1, 1) : (timeDomain[i] - 128) / 128;
    squareSum += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
    if (i > 0 && ((sample >= 0) !== (previousSample >= 0))) crossings += 1;
    previousSample = sample;
  }

  const segmentSize = timeDomain.length / waveform.length;
  for (let segment = 0; segment < waveform.length; segment += 1) {
    const start = Math.floor(segment * segmentSize);
    const end = Math.min(timeDomain.length, Math.max(start + 1, Math.floor((segment + 1) * segmentSize)));
    let strongest = 0;
    for (let sampleIndex = start; sampleIndex < end; sampleIndex += 1) {
      const sample = floatInput
        ? clamp(timeDomain[sampleIndex], -1, 1)
        : (timeDomain[sampleIndex] - 128) / 128;
      if (Math.abs(sample) > Math.abs(strongest)) strongest = sample;
    }
    waveform[segment] = strongest;
  }

  const binHz = sampleRate / (magnitude.length * 2);
  let magnitudeSum = 0;
  let weightedFrequency = 0;
  let powerSum = 0;
  let logPowerSum = 0;
  let fluxSum = 0;
  let rolloffBin = 1;
  let rolloffAccumulated = 0;
  let validBins = 0;
  for (let bin = 1; bin < magnitude.length; bin += 1) {
    const value = magnitude[bin] || 0;
    const power = value * value;
    magnitudeSum += value;
    weightedFrequency += bin * binHz * power;
    powerSum += power;
    logPowerSum += Math.log(power + 1e-10);
    fluxSum += Math.max(0, value - (previousMagnitude[bin] || 0));
    validBins += 1;
  }
  const rolloffTarget = powerSum * 0.85;
  for (let bin = 1; bin < magnitude.length; bin += 1) {
    rolloffAccumulated += (magnitude[bin] || 0) ** 2;
    if (rolloffAccumulated >= rolloffTarget) { rolloffBin = bin; break; }
  }
  previousMagnitude.set(magnitude);
  const arithmeticPower = powerSum / Math.max(1, validBins);
  const geometricPower = Math.exp(logPowerSum / Math.max(1, validBins));
  const rms = Math.sqrt(squareSum / Math.max(1, timeDomain.length));
  return {
    rms,
    peak,
    crestFactor: rms > 1e-10 ? peak / rms : 0,
    zeroCrossingRate: crossings / Math.max(1, timeDomain.length - 1),
    spectralCentroidHz: powerSum > 1e-10 ? weightedFrequency / powerSum : 0,
    spectralRolloffHz: rolloffBin * binHz,
    spectralFlatness: arithmeticPower > 1e-10 ? clamp(geometricPower / arithmeticPower) : 0,
    spectralFlux: fluxSum / Math.max(1, validBins),
    magnitudeMean: magnitudeSum / Math.max(1, validBins)
  };
}
