/* SPDX-License-Identifier: GPL-3.0-only */
import assert from 'node:assert/strict';
import { BAND_COUNT, SPECTRUM_BIN_COUNT, SPECTRUM_BAR_OPTIONS, WAVE_COUNT, DEFAULTS } from '../src/core/config.mjs';
import {
  ANALYSER_FFT_SIZE,
  BAR_COUNT,
  ATTACK_SPEED,
  DECAY_SPEED,
  SMOOTHING_PASSES,
  BASS_BOOST,
  MIN_FREQ,
  MAX_FREQ,
  DYNAMIC_RANGE_POWER,
  MIN_BAR_HEIGHT,
  createLogBandMap,
  normalizeFrequencyData,
  fillLogSpectrumTargets,
  averageSpectrumFrames,
  smoothSpectrumSpatial,
  taperSpectrumEdges,
  smoothSpectrumEnvelope,
  extractAudioFeatures,
  measureBassTransient,
  measureWarmLowMidTransient, extractMacroEnergies, MACRO_ENERGY_RANGES, MACRO_ENERGY_FLOOR_DB, MACRO_ENERGY_CEILING_DB,
  lowBandMinHz, lowBandMaxHz, lowMidWeight, triggerSensitivity,
  BASS_SOURCE_BAND_COUNT,
  BASS_IMPULSE_BAND_COUNT
} from '../src/audio/AudioFeatures.mjs';
import { HeartVisualizer, createHeartContour } from '../src/visualizers/heart/HeartVisualizer.mjs';
import { VisualizerRegistry } from '../src/visualizers/registry.mjs';
import { EffectStack } from '../src/effects/EffectStack.mjs';
import { triggerSakugaInteraction } from '../src/effects/SakugaInteractionFX.mjs';
import { BackgroundRenderer } from '../src/render/BackgroundRenderer.mjs';
import {
  drawSpectrum, updateSpectrumPeakHold, smoothWaveField, taperWaveEdges,
  SPECTRUM_DSP_CONFIG,
  barCount, minFreq, maxFreq, bassRangeHz, midRangeHz, trebleRangeHz,
  bassAttack, bassDecay, midAttack, midDecay, trebleAttack, trebleDecay,
  neighborSmoothPasses, bassWeight, midWeight, trebleWeight,
  CHANNEL_BASS, CHANNEL_MID, CHANNEL_TREBLE,
  createSpectrumChannelLayout, createSpectrumChannelBuffers, routeSpectrumChannels,
  smoothChannelSegments, updateChannelEnvelope, updateFallToZeroEnvelope, buildSeparatedSpectrumTargets,
  applyPresentationContourCoupling, updateSpectrumColorMotion,
  MIN_GLOW, MAX_GLOW, MONSTERCAT_SPREAD,
  readSpectrumLevels, applyMonstercatFilter, updateBarMotion, createBarState, updateBarState
} from '../src/visualizers/spectrum/SpectrumVisualizer.mjs';

assert.equal(BAND_COUNT, 64);
assert.equal(SPECTRUM_BIN_COUNT, 192);
assert.deepEqual(SPECTRUM_BAR_OPTIONS, [48, 64, 96, 128, 160, 192, 256, 320]);
assert.equal(DEFAULTS.spectrumBars, 64);
assert.equal(WAVE_COUNT, 128);
assert.equal(ANALYSER_FFT_SIZE, 4096);
assert.equal(BAR_COUNT, 128);
assert.equal(ATTACK_SPEED, 0.78);
assert.equal(DECAY_SPEED, 0.20);
assert.equal(SMOOTHING_PASSES, 2);
assert.equal(BASS_BOOST, 1.22);
assert.equal(MIN_FREQ, 20);
assert.equal(MAX_FREQ, 16000);
assert.equal(DYNAMIC_RANGE_POWER, 1.38);
assert.equal(MIN_BAR_HEIGHT, 2.8);
assert.equal(BASS_SOURCE_BAND_COUNT, 63, 'The low-frequency display region covers approximately 20–250 Hz');
assert.equal(BASS_IMPULSE_BAND_COUNT, 55, 'Legacy bass-only detector remains available for compatibility');
assert.equal(lowBandMinHz, 40);
assert.equal(lowBandMaxHz, 360);
assert.equal(lowMidWeight, 0.64);
assert.equal(triggerSensitivity, 1.12);

// The new trigger covers bass plus warm low-mids, while excluding vocal/treble bands.
const lowMidMap = createLogBandMap(SPECTRUM_BIN_COUNT, 48000, ANALYSER_FFT_SIZE, ANALYSER_FFT_SIZE / 2);
const warmPrevious = new Float32Array(SPECTRUM_BIN_COUNT);
const warmDetector = { average: 0 };
const warmKick = new Float32Array(SPECTRUM_BIN_COUNT);
for (let index = 0; index < lowMidMap.length; index += 1) {
  const band = lowMidMap[index];
  if (band.centerHz >= 45 && band.centerHz <= 165) warmKick[index] = 0.34;
}
const warmBassHit = measureWarmLowMidTransient(warmKick, warmPrevious, warmDetector, 1 / 60, lowMidMap);
assert(warmBassHit.selectedBands > 0 && warmBassHit.energy > 0.04 && warmBassHit.impulse > 0.022, 'Deep bass energy produces a right-rise trigger');
const lowMidPrevious = new Float32Array(SPECTRUM_BIN_COUNT);
const lowMidDetector = { average: 0 };
const warmLowMidKick = new Float32Array(SPECTRUM_BIN_COUNT);
for (let index = 0; index < lowMidMap.length; index += 1) {
  const band = lowMidMap[index];
  if (band.centerHz >= 230 && band.centerHz <= 350) warmLowMidKick[index] = 0.42;
}
const warmLowMidHit = measureWarmLowMidTransient(warmLowMidKick, lowMidPrevious, lowMidDetector, 1 / 60, lowMidMap);
assert(warmLowMidHit.selectedBands > 0 && warmLowMidHit.impulse > 0.022, 'Warm low-mid thumps between 230 and 350 Hz can lift the crest');
const vocalOnly = new Float32Array(SPECTRUM_BIN_COUNT);
for (let index = 0; index < lowMidMap.length; index += 1) {
  if (lowMidMap[index].centerHz >= 700 && lowMidMap[index].centerHz <= 2400) vocalOnly[index] = 0.9;
}
const vocalOnlyPrevious = new Float32Array(SPECTRUM_BIN_COUNT);
const vocalOnlyHit = measureWarmLowMidTransient(vocalOnly, vocalOnlyPrevious, { average: 0 }, 1 / 60, lowMidMap);
assert.equal(vocalOnlyHit.energy, 0, 'Vocal-mid energy above 360 Hz is excluded from the crest trigger');
const upperLowMidOnly = new Float32Array(SPECTRUM_BIN_COUNT);
for (let index = 0; index < lowMidMap.length; index += 1) {
  if (lowMidMap[index].centerHz >= 390 && lowMidMap[index].centerHz <= 700) upperLowMidOnly[index] = 0.9;
}
const upperLowMidHit = measureWarmLowMidTransient(upperLowMidOnly, new Float32Array(SPECTRUM_BIN_COUNT), { average: 0 }, 1 / 60, lowMidMap);
assert.equal(upperLowMidHit.energy, 0, 'Upper low-mids above the 360 Hz trigger ceiling cannot cause small extra crests');
const warmSustain = measureWarmLowMidTransient(warmLowMidKick, lowMidPrevious, lowMidDetector, 1 / 60, lowMidMap);
assert.equal(warmSustain.flux, 0, 'A sustained warm low-mid note does not repeatedly trigger the crest');
assert.equal(warmSustain.impulse, 0, 'A sustained warm low-mid note does not relaunch the wave');
assert.equal(DEFAULTS.sensitivity, 1.35);
assert.equal(DEFAULTS.reduceMotion, false);
assert.equal(DEFAULTS.sakugaFx, true);
assert.equal('audioImpactFx' in DEFAULTS, false);

// Frost-style macro extraction produces exactly three normalized values and
// completely ignores bins above 2200 Hz.
assert.deepEqual(MACRO_ENERGY_RANGES.bass, [20, 140]);
assert.deepEqual(MACRO_ENERGY_RANGES.mid, [200, 2200]);
assert.equal(MACRO_ENERGY_FLOOR_DB, -90);
assert.equal(MACRO_ENERGY_CEILING_DB, -24);
const macroDb = new Float32Array(ANALYSER_FFT_SIZE / 2).fill(-100);
const macroSampleRate = 48000;
const macroBinHz = macroSampleRate / ANALYSER_FFT_SIZE;
for (let bin = 1; bin < macroDb.length; bin += 1) {
  const hz = bin * macroBinHz;
  if (hz >= 20 && hz <= 140) macroDb[bin] = -42;
  else if (hz >= 200 && hz <= 2200) macroDb[bin] = -54;
  else if (hz > 2200) macroDb[bin] = -12;
}
const macroEnergies = extractMacroEnergies(macroDb, macroSampleRate, ANALYSER_FFT_SIZE);
assert.equal(macroEnergies.length, 3, 'Only bass, mid and overall macro energies are extracted');
assert(macroEnergies[0] > macroEnergies[1], 'The bass macro measures its own 20–140 Hz energy');
assert(macroEnergies[1] > 0 && macroEnergies[2] > 0, 'Mid and overall energy normalize into the 0–1 range');
const highOnlyChanged = macroDb.slice();
for (let bin = 1; bin < highOnlyChanged.length; bin += 1) if (bin * macroBinHz > 2200) highOnlyChanged[bin] = -96;
assert.deepEqual(Array.from(extractMacroEnergies(highOnlyChanged, macroSampleRate, ANALYSER_FFT_SIZE)), Array.from(macroEnergies),
  'Noisy highs above 2200 Hz have zero influence on Spectrum macro energy');
// Bass-onset analysis is isolated to low logarithmic source bands.
const bassPrevious = new Float32Array(BASS_SOURCE_BAND_COUNT);
const bassDetectorState = { average: 0 };
const bassFrame = new Float32Array(SPECTRUM_BIN_COUNT);
bassFrame.fill(0.56, 0, BASS_SOURCE_BAND_COUNT);
const bassKick = measureBassTransient(bassFrame, bassPrevious, bassDetectorState, 1 / 60);
assert(bassKick.energy > 0.5 && bassKick.flux > 0.5 && bassKick.impulse > 0.5, 'A low-frequency onset produces a strong transient impulse');
const bassSustain = measureBassTransient(bassFrame, bassPrevious, bassDetectorState, 1 / 60);
assert.equal(bassSustain.flux, 0, 'A steady bass tone has no new spectral flux');
assert.equal(bassSustain.impulse, 0, 'A steady bass tone does not retrigger the directional wave');
assert(bassDetectorState.average > 0, 'The transient detector maintains a short-term bass average');
const trebleOnlyForBass = new Float32Array(SPECTRUM_BIN_COUNT);
trebleOnlyForBass.fill(0.8, BASS_SOURCE_BAND_COUNT);
const trebleAsBass = measureBassTransient(trebleOnlyForBass, bassPrevious, bassDetectorState, 1 / 60);
assert.equal(trebleAsBass.energy, 0, 'Treble-only transients cannot launch the bass ripple');
assert.equal(trebleAsBass.flux, 0, 'Treble-only spectral flux is excluded from bass onset detection');
assert.equal(trebleAsBass.impulse, 0, 'Treble-only changes cannot create directional wave impulses');

// Monstercat-style horizontal spectrum uses three exclusive logarithmic lanes.
assert.equal(barCount, BAR_COUNT);
assert.equal(minFreq, 20);
assert.equal(maxFreq, 16000);
assert.equal(SPECTRUM_DSP_CONFIG.barCount, BAR_COUNT);
assert.equal(SPECTRUM_DSP_CONFIG.minFreq, MIN_FREQ);
assert.equal(SPECTRUM_DSP_CONFIG.maxFreq, MAX_FREQ);
assert.deepEqual(bassRangeHz, [20, 250]);
assert.deepEqual(midRangeHz, [250, 4000]);
assert.deepEqual(trebleRangeHz, [4000, 16000]);
assert.equal(neighborSmoothPasses, 3);
assert.equal(SPECTRUM_DSP_CONFIG.neighborSmoothRadius, 3);
assert.equal(SPECTRUM_DSP_CONFIG.edgeTaper, 4);
assert.equal(bassWeight, 1.12);
assert.equal(midWeight, 1.00);
assert.equal(trebleWeight, 0.88);
assert.equal(SPECTRUM_DSP_CONFIG.attackSpeed, 0.054);
assert.equal(SPECTRUM_DSP_CONFIG.colorReactStrength, 0.42);
assert.equal(SPECTRUM_DSP_CONFIG.fullColumnGlowSpread, 5.5);
assert.equal(SPECTRUM_DSP_CONFIG.contourSmoothingRadius, 5);
assert.equal(SPECTRUM_DSP_CONFIG.contourSmoothingPasses, 2);
assert.equal(SPECTRUM_DSP_CONFIG.contourCouplingStrength, 0.50);
assert.equal(SPECTRUM_DSP_CONFIG.laneSeamBlendBars, 8);
assert.equal(SPECTRUM_DSP_CONFIG.laneSeamBlendStrength, 0.84);
assert.equal(SPECTRUM_DSP_CONFIG.contourAttack, 0.010);
assert.equal(SPECTRUM_DSP_CONFIG.contourDecay, 0.078);
assert.equal(SPECTRUM_DSP_CONFIG.contourPeakDecay, 0.068);
assert.equal(SPECTRUM_DSP_CONFIG.connectedContourPeakBlend, 0.12);
assert.equal(SPECTRUM_DSP_CONFIG.peakCapMinSeparationPx, 5.0);
assert.equal(SPECTRUM_DSP_CONFIG.connectedContourTension, 0.68);
assert.equal(SPECTRUM_DSP_CONFIG.fallToZero.restSeconds, 0.065);
assert.equal(SPECTRUM_DSP_CONFIG.fallToZero.candidateSeconds, 0.045);
assert.equal(SPECTRUM_DSP_CONFIG.fallToZero.minDropPx, 1.2);
assert.equal(SPECTRUM_DSP_CONFIG.fallToZero.dropRatio, 0.36);
assert.equal(SPECTRUM_DSP_CONFIG.fallToZero.decayMultiplier, 0.38);
assert(SPECTRUM_DSP_CONFIG.laneSeamBlendStrength > SPECTRUM_DSP_CONFIG.contourCouplingStrength,
  'Lane seams receive stronger presentation blending than the rest of the row');
assert.equal(SPECTRUM_DSP_CONFIG.beatBounceStrength, 0.052);
assert.equal(SPECTRUM_DSP_CONFIG.beatBounceRiseGateHeight, 8.0);
assert(SPECTRUM_DSP_CONFIG.beatBounceLaneWeights[CHANNEL_BASS] > SPECTRUM_DSP_CONFIG.beatBounceLaneWeights[CHANNEL_MID],
  'Trap-style beat bounce is weighted toward the bass lane');
assert.equal(SPECTRUM_DSP_CONFIG.decaySpeed, 0.21);
assert(SPECTRUM_DSP_CONFIG.decaySpeed < 0.24, 'Bass bars release quickly enough to separate beats near the 104 BPM reference without a linear snap');
assert.equal(SPECTRUM_DSP_CONFIG.beatBounceRelease, 0.18, 'Beat bounce releases smoothly and cannot keep re-inflating falling bars');
assert(trebleAttack < midAttack && midAttack > bassAttack * 0.9, 'Treble snaps faster while bass and mid retain body');
assert(bassDecay > midDecay && midDecay > trebleDecay, 'Bass, mid and treble have progressively shorter independent releases');

const sampleRate = 48000;
const fftBinCount = ANALYSER_FFT_SIZE / 2;
const logMap = createLogBandMap(SPECTRUM_BIN_COUNT, sampleRate, ANALYSER_FFT_SIZE, fftBinCount);
assert.equal(logMap.length, SPECTRUM_BIN_COUNT);
const channelLayout = createSpectrumChannelLayout(128, logMap, SPECTRUM_BIN_COUNT);
assert.equal(channelLayout.channelIds.length, 128);
assert(channelLayout.centerFrequencies[0] < channelLayout.centerFrequencies[64]);
assert(channelLayout.centerFrequencies[64] < channelLayout.centerFrequencies[127]);
const bassIndexes = Array.from(channelLayout.channelIds, (channel, index) => channel === CHANNEL_BASS ? index : -1).filter((index) => index >= 0);
const midIndexes = Array.from(channelLayout.channelIds, (channel, index) => channel === CHANNEL_MID ? index : -1).filter((index) => index >= 0);
const trebleIndexes = Array.from(channelLayout.channelIds, (channel, index) => channel === CHANNEL_TREBLE ? index : -1).filter((index) => index >= 0);
assert(bassIndexes.length > 15 && bassIndexes[0] === 0, '20–250 Hz bass occupies the leftmost frequency bars');
assert(midIndexes.length > 20 && midIndexes[0] > bassIndexes.at(-1), '250–4000 Hz melody/mids occupy the centre bars');
assert(trebleIndexes.length > 10 && trebleIndexes[0] > midIndexes.at(-1), '4–16 kHz treble occupies the rightmost bars');
assert(bassIndexes.every((index) => channelLayout.centerFrequencies[index] >= 20 && channelLayout.centerFrequencies[index] < 250), 'Every bass bar maps only to its configured frequency range');
assert(midIndexes.every((index) => channelLayout.centerFrequencies[index] >= 250 && channelLayout.centerFrequencies[index] < 4000), 'Every mid bar maps only to its configured frequency range');
assert(trebleIndexes.every((index) => channelLayout.centerFrequencies[index] >= 4000 && channelLayout.centerFrequencies[index] <= 16000), 'Every treble bar maps only to its configured frequency range');
const highLayout = createSpectrumChannelLayout(320, logMap, SPECTRUM_BIN_COUNT);
assert(highLayout.channelIds.length === 320 && highLayout.centerFrequencies[0] < highLayout.centerFrequencies.at(-1), 'The frequency lanes remain ordered at 320 display bars');
for (const count of SPECTRUM_BAR_OPTIONS) {
  const layout = createSpectrumChannelLayout(count, logMap, SPECTRUM_BIN_COUNT);
  for (let index = 0; index < count; index += 1) {
    const owner = layout.channelIds[index];
    for (let source = layout.sourceStarts[index]; source < layout.sourceEnds[index]; source += 1) {
      const center = logMap[source].centerHz;
      const remainsInOwner = owner === CHANNEL_BASS
        ? center < 250
        : owner === CHANNEL_MID
          ? center >= 250 && center < 4000
          : center >= 4000;
      assert(remainsInOwner, `${count}-bar display column ${index} never aggregates FFT bands from another frequency lane`);
    }
  }
}
assert(Math.abs(channelLayout.frequencyWeights[bassIndexes.at(-1)] - midWeight) < 0.06, 'Bass gain tapers smoothly into the mid lane');
assert(Math.abs(channelLayout.frequencyWeights[trebleIndexes[0]] - midWeight) < 0.06, 'Treble gain begins smoothly at the mid/treble boundary');

// Routing is exclusive: low, mid and treble never write into another lane's buffer.
const channelBuffers = createSpectrumChannelBuffers(128);
const routedLevels = new Float32Array(128);
const routedPeaks = new Float32Array(128);
for (let index = 0; index < 128; index += 1) {
  routedLevels[index] = channelLayout.channelIds[index] === CHANNEL_BASS ? 0.58
    : channelLayout.channelIds[index] === CHANNEL_MID ? 0.42 : 0.86;
  routedPeaks[index] = routedLevels[index];
}
routeSpectrumChannels(routedLevels, routedPeaks, channelLayout, channelBuffers);
assert(bassIndexes.every((index) => Math.abs(channelBuffers[CHANNEL_BASS].raw[index] - 0.58) < 1e-6), 'Bass energy is routed only to the bass lane');
assert(midIndexes.every((index) => Math.abs(channelBuffers[CHANNEL_MID].raw[index] - 0.42) < 1e-6), 'Melody energy is routed only to the mid lane');
assert(trebleIndexes.every((index) => Math.abs(channelBuffers[CHANNEL_TREBLE].raw[index] - 0.86) < 1e-6), 'Crisp transients are routed only to the treble lane');
assert(bassIndexes.every((index) => channelBuffers[CHANNEL_MID].raw[index] === 0 && channelBuffers[CHANNEL_TREBLE].raw[index] === 0), 'Bass never stacks onto mid/treble buffers');
assert(midIndexes.every((index) => channelBuffers[CHANNEL_BASS].raw[index] === 0 && channelBuffers[CHANNEL_TREBLE].raw[index] === 0), 'Mid energy never stacks onto bass/treble buffers');
assert(trebleIndexes.every((index) => channelBuffers[CHANNEL_BASS].raw[index] === 0 && channelBuffers[CHANNEL_MID].raw[index] === 0), 'Treble transients never stack onto bass/mid buffers');

// Local Gaussian smoothing is confined to each contiguous channel segment.
const bassSegment = channelLayout.segments[CHANNEL_BASS][0];
const midSegment = channelLayout.segments[CHANNEL_MID][0];
const trebleSegment = channelLayout.segments[CHANNEL_TREBLE][0];
const smoothingInput = new Float32Array(128);
const smoothingOutput = new Float32Array(128);
const smoothingScratchA = new Float32Array(128);
const smoothingScratchB = new Float32Array(128);
smoothingInput[Math.floor((bassSegment.start + bassSegment.end) / 2)] = 1;
smoothChannelSegments(smoothingInput, smoothingOutput, smoothingScratchA, smoothingScratchB, channelLayout.segments[CHANNEL_BASS], 2, 2);
assert(smoothingOutput[Math.floor((bassSegment.start + bassSegment.end) / 2)] > 0, 'Bass local smoothing preserves its own rounded peak');
assert(smoothingOutput[midSegment.start] === 0 && smoothingOutput[trebleSegment.start] === 0, 'Bass smoothing cannot leak into mid or treble lanes');
const jaggedInput = new Float32Array(128);
const jaggedOutput = new Float32Array(128);
const jaggedScratchA = new Float32Array(128);
const jaggedScratchB = new Float32Array(128);
for (let index = trebleSegment.start; index < trebleSegment.end; index += 1) {
  jaggedInput[index] = index % 2 === 0 ? 0.82 : 0.24;
}
smoothChannelSegments(jaggedInput, jaggedOutput, jaggedScratchA, jaggedScratchB,
  channelLayout.segments[CHANNEL_TREBLE], SPECTRUM_DSP_CONFIG.neighborSmoothRadius,
  SPECTRUM_DSP_CONFIG.neighborSmoothPasses);
const jaggedOriginalStep = Math.abs(jaggedInput[trebleSegment.start + 8] - jaggedInput[trebleSegment.start + 9]);
const jaggedSmoothedStep = Math.abs(jaggedOutput[trebleSegment.start + 8] - jaggedOutput[trebleSegment.start + 9]);
assert(jaggedSmoothedStep < jaggedOriginalStep * 0.22,
  'Repeated local smoothing suppresses alternating bar flicker into one calmer wave surface');

// Independent attack and decay: treble snaps up faster; bass keeps the longest body.
const bassEnvelope = new Float32Array([0]);
const trebleEnvelope = new Float32Array([0]);
updateChannelEnvelope(bassEnvelope, new Float32Array([1]), 0.02, bassAttack, bassDecay);
updateChannelEnvelope(trebleEnvelope, new Float32Array([1]), 0.02, trebleAttack, trebleDecay);
assert(trebleEnvelope[0] > bassEnvelope[0], 'A treble/snare transient rises independently and faster than bass');
const bassRelease = new Float32Array([1]);
const trebleRelease = new Float32Array([1]);
updateChannelEnvelope(bassRelease, new Float32Array([0]), 0.10, bassAttack, bassDecay, 0);
updateChannelEnvelope(trebleRelease, new Float32Array([0]), 0.10, trebleAttack, trebleDecay, 0);
assert(bassRelease[0] > trebleRelease[0], 'Bass release is longer and does not inherit the treble transient envelope');
const advanceChannel = (frames, frameSeconds, decay) => {
  const value = new Float32Array([1]);
  const target = new Float32Array([0]);
  for (let frame = 0; frame < frames; frame += 1) updateChannelEnvelope(value, target, frameSeconds, bassAttack, decay, 0);
  return value[0];
};
assert(Math.abs(advanceChannel(30, 1 / 60, bassDecay) - advanceChannel(15, 1 / 30, bassDecay)) < 1e-5,
  'Independent lane decay is frame-rate independent at 30/60 FPS');

// A decisive drop must complete its fall and a short zero rest before another
// upward target can be admitted. The pending target is intentionally kept high
// during the drop to prove that it cannot reverse the falling edge.
function runFallToZeroCycle(fps) {
  const dt = 1 / fps;
  const current = new Float32Array([100]);
  const target = new Float32Array([100]);
  const releaseState = new Uint8Array(1);
  const releaseRest = new Float32Array(1);
  const candidateTime = new Float32Array(1);
  const update = () => updateFallToZeroEnvelope(
    current, target, releaseState, releaseRest, dt,
    bassAttack, bassDecay, SPECTRUM_DSP_CONFIG.fallToZero,
    SPECTRUM_DSP_CONFIG.zeroSnapThreshold, candidateTime
  );
  for (let frame = 0; frame < Math.round(0.08 * fps); frame += 1) update();
  target[0] = 0;
  for (let frame = 0; frame < Math.ceil(SPECTRUM_DSP_CONFIG.fallToZero.candidateSeconds * fps); frame += 1) update();
  assert.equal(releaseState[0], 1, 'A sustained decisive drop is confirmed before the one-way fall latches');
  for (let frame = 0; frame < Math.round(0.08 * fps); frame += 1) {
    target[0] = 100; // New audio arrives while the previous column is still falling.
    const previous = current[0];
    update();
    assert(current[0] <= previous + 1e-5,
      'A pending new attack cannot reverse a column while its fall-to-zero cycle is latched');
  }
  let framesToZero = 0;
  while (releaseState[0] !== 2 && framesToZero < fps) {
    update();
    framesToZero += 1;
  }
  assert.equal(current[0], 0, 'The column reaches the exact baseline before re-arming');
  assert.equal(releaseState[0], 2, 'The column enters an explicit zero-rest state');
  const restFrames = Math.ceil(SPECTRUM_DSP_CONFIG.fallToZero.restSeconds * fps);
  for (let frame = 0; frame < restFrames; frame += 1) {
    const wasResting = releaseState[0] === 2;
    update();
    if (wasResting) assert.equal(current[0], 0, 'The column remains at baseline during its rest interval');
  }
  assert.equal(releaseState[0], 0, 'The rest interval completes before re-arming');
  update();
  assert(current[0] > 0, 'The waiting audio target can rise only after the zero/rest cycle completes');
  return { framesToZero, height: current[0] };
}
const fallCycle30 = runFallToZeroCycle(30);
const fallCycle60 = runFallToZeroCycle(60);
assert(Math.abs(fallCycle30.framesToZero / 30 - fallCycle60.framesToZero / 60) < 0.04,
  'Fall-to-zero timing remains consistent at 30 and 60 FPS');
const smallDropCurrent = new Float32Array([100]);
const smallDropTarget = new Float32Array([92]);
const smallDropState = new Uint8Array(1);
const smallDropRest = new Float32Array(1);
updateFallToZeroEnvelope(smallDropCurrent, smallDropTarget, smallDropState, smallDropRest, 1 / 60, bassAttack, bassDecay);
assert.equal(smallDropState[0], 0, 'Small spectral level fluctuations do not start a full fall-to-zero cycle');
assert(smallDropCurrent[0] < 100 && smallDropCurrent[0] > 92,
  'Small fluctuations continue to use the ordinary smooth release envelope');
const transientDipCurrent = new Float32Array([100]);
const transientDipTarget = new Float32Array([40]);
const transientDipState = new Uint8Array(1);
const transientDipRest = new Float32Array(1);
const transientDipTimer = new Float32Array(1);
updateFallToZeroEnvelope(transientDipCurrent, transientDipTarget, transientDipState, transientDipRest,
  1 / 60, bassAttack, bassDecay, SPECTRUM_DSP_CONFIG.fallToZero,
  SPECTRUM_DSP_CONFIG.zeroSnapThreshold, transientDipTimer);
transientDipTarget[0] = 100;
for (let frame = 0; frame < 4; frame += 1) {
  updateFallToZeroEnvelope(transientDipCurrent, transientDipTarget, transientDipState, transientDipRest,
    1 / 60, bassAttack, bassDecay, SPECTRUM_DSP_CONFIG.fallToZero,
    SPECTRUM_DSP_CONFIG.zeroSnapThreshold, transientDipTimer);
}
assert.equal(transientDipState[0], 0,
  'A brief FFT dip that recovers before the confirmation window cannot trigger a disruptive full fall');

// Presentation-only coupling hides hard lane seams without mutating the
// independent frequency-channel buffers or their persistent DSP envelopes.
const seamValues = new Float32Array(36);
seamValues.fill(80, 0, 12);
seamValues.fill(14, 12, 24);
seamValues.fill(52, 24, 36);
const seamBefore = seamValues.slice();
const seamSegments = [[{ start: 0, end: 12 }], [{ start: 12, end: 24 }], [{ start: 24, end: 36 }]];
applyPresentationContourCoupling(
  seamValues,
  new Float32Array(36),
  new Float32Array(36),
  new Float32Array(36),
  seamSegments
);
assert(Math.abs(seamValues[11] - seamValues[12]) < Math.abs(seamBefore[11] - seamBefore[12]) * 0.10,
  'Mirrored bass/mid boundary bars converge to within ten percent of their original height step');
assert(Math.abs(seamValues[23] - seamValues[24]) < Math.abs(seamBefore[23] - seamBefore[24]) * 0.10,
  'Mirrored mid/treble boundary bars converge to within ten percent of their original height step');
assert.notEqual(seamValues[7], seamBefore[7], 'Full-row contour coupling gently connects bars leading into the lane seam');

// Trap Nation-style beat bounce is a lane-local height multiplier. A beat
// accent strengthens a bass-owned bar without creating energy in other lanes.
const makeBeatBounceFixture = (pulse) => {
  const fixture = makeDisplayFixture();
  const index = bassIndexes[Math.floor(bassIndexes.length / 2)];
  fixture.rawLevels[index] = 0.88;
  fixture.rawPeaks[index] = 0.88;
  buildSeparatedSpectrumTargets(fixture, 128, 220, 1 / 60, pulse);
  return { fixture, index };
};
const noBounceFixture = makeBeatBounceFixture(0);
const withBounceFixture = makeBeatBounceFixture(1);
assert(withBounceFixture.fixture.heights[withBounceFixture.index] > noBounceFixture.fixture.heights[noBounceFixture.index],
  'A beat pulse gives the bass-owned bar a concise Trap Nation-style upward bounce');
assert(withBounceFixture.fixture.channels[CHANNEL_MID].current.every((value) => value === 0)
  && withBounceFixture.fixture.channels[CHANNEL_TREBLE].current.every((value) => value === 0),
  'Beat bounce does not inject bass signal into mid or treble DSP envelopes');
assert(withBounceFixture.fixture.channels[CHANNEL_BASS].releaseState instanceof Uint8Array
  && withBounceFixture.fixture.channels[CHANNEL_BASS].peakReleaseState instanceof Uint8Array
  && withBounceFixture.fixture.channels[CHANNEL_BASS].releaseCandidateTime instanceof Float32Array,
  'Body and peak envelopes keep independent fall-to-zero and re-arm state with a decline-confirmation timer');

// Integration check: a bass-only impulse changes bass bars without lifting
// any mid/treble bar through a shared whole-row DSP accumulator.
function makeDisplayFixture() {
  const count = 128;
  return {
    rawLevels: new Float32Array(count), rawPeaks: new Float32Array(count),
    layout: channelLayout, channels: createSpectrumChannelBuffers(count),
    levels: new Float32Array(count), peaks: new Float32Array(count), shaped: new Float32Array(count),
    targetHeights: new Float32Array(count), currentHeights: new Float32Array(count),
    peakTargets: new Float32Array(count), peakHeights: new Float32Array(count),
    heights: new Float32Array(count), topHeights: new Float32Array(count),
    contourHeights: new Float32Array(count), contourPeakHeights: new Float32Array(count),
    bassEnergy: new Float32Array(count), midEnergy: new Float32Array(count), trebleEnergy: new Float32Array(count),
    active: new Uint8Array(count)
  };
}

// A 104 BPM reference has about 0.577s between quarter-note beats. The
// combined lane + presentation release should be mostly settled by then.
function measureBassReleaseAtFps(fps) {
  const fixture = makeDisplayFixture();
  const index = bassIndexes[Math.floor(bassIndexes.length / 2)];
  const dt = 1 / fps;
  fixture.rawLevels[index] = 0.96;
  fixture.rawPeaks[index] = 0.96;
  buildSeparatedSpectrumTargets(fixture, 128, 220, dt, 0);
  const initial = fixture.heights[index];
  fixture.rawLevels.fill(0);
  fixture.rawPeaks.fill(0);
  const frames = Math.round((60 / 104) * fps);
  for (let frame = 0; frame < frames; frame += 1) {
    buildSeparatedSpectrumTargets(fixture, 128, 220, dt, 0);
  }
  return { ratio: initial > 0 ? fixture.heights[index] / initial : 0, fixture, index };
}
const bassRelease30 = measureBassReleaseAtFps(30);
const bassRelease60 = measureBassReleaseAtFps(60);
assert(bassRelease60.ratio < 0.01 && bassRelease30.ratio < 0.01,
  'A decisive bass release is effectively at baseline before the next 104 BPM beat');
assert(Math.abs(bassRelease30.ratio - bassRelease60.ratio) < 0.025,
  'The full lane-plus-contour release remains consistent at 30 and 60 FPS');

// A beat pulse is not allowed to multiply a bar that is already above its
// current target and falling. Only a genuine fresh upward target delta gets
// the Trap-style extra bounce.
function makeFallingBeatFixture(pulse) {
  const fixture = makeDisplayFixture();
  const index = bassIndexes[Math.floor(bassIndexes.length / 2)];
  fixture.channels[CHANNEL_BASS].current[index] = 72;
  fixture.channels[CHANNEL_BASS].currentPeaks[index] = 72;
  fixture.contourHeights[index] = 72;
  fixture.contourPeakHeights[index] = 72;
  buildSeparatedSpectrumTargets(fixture, 128, 220, 1 / 60, pulse);
  return { height: fixture.heights[index], fixture, index };
}
const fallingWithoutBeat = makeFallingBeatFixture(0);
const fallingWithBeat = makeFallingBeatFixture(1);
assert.equal(fallingWithBeat.height, fallingWithoutBeat.height,
  'A new beat cannot inflate a bass bar while its current height is above its target and falling');
assert.equal(fallingWithBeat.fixture.channels[CHANNEL_BASS].riseDelta[fallingWithBeat.index], 0,
  'The no-reinflate gate is driven by the measured positive target-current delta');
function makeLockedFallingBeatFixture(pulse) {
  const fixture = makeDisplayFixture();
  const index = bassIndexes[Math.floor(bassIndexes.length / 2)];
  const channel = fixture.channels[CHANNEL_BASS];
  channel.current[index] = 72;
  channel.currentPeaks[index] = 96;
  channel.releaseState[index] = 1;
  fixture.rawLevels[index] = 0.96;
  fixture.rawPeaks[index] = 0.96; // A stale peak cap must be released with the body.
  buildSeparatedSpectrumTargets(fixture, 128, 220, 1 / 60, pulse);
  return { fixture, index };
}
const lockedFallNoBeat = makeLockedFallingBeatFixture(0);
const lockedFallWithBeat = makeLockedFallingBeatFixture(1);
assert.equal(lockedFallWithBeat.fixture.channels[CHANNEL_BASS].current[lockedFallWithBeat.index],
  lockedFallNoBeat.fixture.channels[CHANNEL_BASS].current[lockedFallNoBeat.index],
  'A fresh beat cannot re-inflate the channel envelope of a bar whose fall-to-zero gate is latched');
assert.equal(lockedFallWithBeat.fixture.channels[CHANNEL_BASS].currentPeaks[lockedFallWithBeat.index],
  lockedFallNoBeat.fixture.channels[CHANNEL_BASS].currentPeaks[lockedFallNoBeat.index],
  'A fresh beat cannot re-inflate the peak cap of a bar whose fall-to-zero gate is latched');
assert.equal(lockedFallWithBeat.fixture.channels[CHANNEL_BASS].peakReleaseState[lockedFallWithBeat.index], 1,
  'A decisive body fall also latches its historical peak cap into release');
const bassOnlyFixture = makeDisplayFixture();
const bassImpulseIndex = bassIndexes[Math.floor(bassIndexes.length / 2)];
bassOnlyFixture.rawLevels[bassImpulseIndex] = 0.95;
bassOnlyFixture.rawPeaks[bassImpulseIndex] = 0.95;
buildSeparatedSpectrumTargets(bassOnlyFixture, 128, 220, 1 / 60);
assert(bassOnlyFixture.currentHeights[bassImpulseIndex] > 0, 'Bass-only signal produces visible left-lane bar height');
assert(midIndexes.every((index) => bassOnlyFixture.currentHeights[index] === 0), 'Bass-only signal cannot lift any mid bar');
assert(trebleIndexes.every((index) => bassOnlyFixture.currentHeights[index] === 0), 'Bass-only signal cannot lift any treble bar');

// The display contour must bridge the bass/mid join even though the underlying
// per-lane current-height buffers remain completely isolated.
const seamImpulseFixture = makeDisplayFixture();
const bassEdgeIndex = bassSegment.end - 1;
seamImpulseFixture.rawLevels[bassEdgeIndex] = 0.98;
seamImpulseFixture.rawPeaks[bassEdgeIndex] = 0.98;
buildSeparatedSpectrumTargets(seamImpulseFixture, 128, 220, 1 / 30);
assert(seamImpulseFixture.heights[midSegment.start] > 0.65,
  'Presentation coupling carries a visible contour across the bass/mid boundary');
assert.equal(seamImpulseFixture.channels[CHANNEL_MID].current[midSegment.start], 0,
  'Boundary continuity never writes bass energy into the mid DSP envelope');
assert.equal(seamImpulseFixture.active[midSegment.start], 1,
  'A presentation-bridged neighbour bar is marked active and is therefore rendered');
const midOnlyFixture = makeDisplayFixture();
const midImpulseIndex = midIndexes[Math.floor(midIndexes.length / 2)];
midOnlyFixture.rawLevels[midImpulseIndex] = 0.95;
midOnlyFixture.rawPeaks[midImpulseIndex] = 0.95;
buildSeparatedSpectrumTargets(midOnlyFixture, 128, 220, 1 / 60);
assert(midOnlyFixture.currentHeights[midImpulseIndex] > 0, 'Mid-only signal produces visible centre-lane bar height');
assert(bassIndexes.every((index) => midOnlyFixture.currentHeights[index] === 0), 'Mid-only signal cannot lift any bass bar');
assert(trebleIndexes.every((index) => midOnlyFixture.currentHeights[index] === 0), 'Mid-only signal cannot lift any treble bar');
const trebleOnlyFixture = makeDisplayFixture();
const trebleImpulseIndex = trebleIndexes[Math.floor(trebleIndexes.length / 2)];
trebleOnlyFixture.rawLevels[trebleImpulseIndex] = 0.95;
trebleOnlyFixture.rawPeaks[trebleImpulseIndex] = 0.95;
buildSeparatedSpectrumTargets(trebleOnlyFixture, 128, 220, 1 / 60);
assert(trebleOnlyFixture.currentHeights[trebleImpulseIndex] > 0, 'Treble-only signal produces visible right-lane bar height');
assert(bassIndexes.every((index) => trebleOnlyFixture.currentHeights[index] === 0), 'Treble-only signal cannot lift any bass bar');
assert(midIndexes.every((index) => trebleOnlyFixture.currentHeights[index] === 0), 'Treble-only signal cannot lift any mid bar');

// The generic full-spectrum helper still forms a rounded curve and tapers only the outer edges.
const oceanImpulse = new Float32Array(128);
const oceanOutput = new Float32Array(128);
const oceanScratchA = new Float32Array(128);
const oceanScratchB = new Float32Array(128);
oceanImpulse[64] = 1;
smoothWaveField(oceanImpulse, oceanOutput, oceanScratchA, oceanScratchB, 2, neighborSmoothPasses);
assert(oceanOutput[64] > oceanOutput[63] && oceanOutput[63] > oceanOutput[61], 'Neighbour smoothing forms a continuous local crest');
const taperedOcean = new Float32Array(128).fill(1);
taperWaveEdges(taperedOcean);
assert.equal(taperedOcean[0], 0);
assert.equal(taperedOcean.at(-1), 0);
assert(taperedOcean[1] < taperedOcean[2] && taperedOcean[2] < taperedOcean[4], 'Outer edge bars taper smoothly toward the baseline');

for (const band of logMap) {
  assert(band.start >= 1 && band.end > band.start && band.end <= fftBinCount);
  assert(band.lowHz < band.highHz);
}
assert(logMap.at(-1).highHz <= 16000.001, 'The last spectrum band is bounded to the configured audible range');
assert(logMap.at(-1).end > 1200, 'The last band reaches the upper audible FFT bins');
assert(logMap[0].centerHz < logMap[32].centerHz && logMap[32].centerHz < logMap.at(-1).centerHz, 'Band centers are logarithmically ordered');

// The Monstercat-style frequency layout reserves visible width for bass.
const bassBandCount = logMap.filter((band) => band.highHz <= 250.0001).length;
const midBandCount = logMap.filter((band) => band.lowHz >= 249.999 && band.highHz <= 4000.0001).length;
const trebleBandCount = logMap.filter((band) => band.lowHz >= 3999.999).length;
assert(Math.abs(bassBandCount / SPECTRUM_BIN_COUNT - 0.33) < 0.01, 'About one third of bars are allocated to sub-bass and bass');
assert(Math.abs(midBandCount / SPECTRUM_BIN_COUNT - 0.40) < 0.01, 'About forty percent of bars are allocated to the midrange');
assert(Math.abs(trebleBandCount / SPECTRUM_BIN_COUNT - 0.27) < 0.01, 'About one quarter of bars are allocated to treble');

// Gaussian spatial smoothing produces rolling hills and tapers both extremes.
const spatialInput = new Float32Array(SPECTRUM_BIN_COUNT);
const spatialOutput = new Float32Array(SPECTRUM_BIN_COUNT);
const spatialScratchA = new Float32Array(SPECTRUM_BIN_COUNT);
const spatialScratchB = new Float32Array(SPECTRUM_BIN_COUNT);
spatialInput[76] = 1;
smoothSpectrumSpatial(spatialInput, spatialOutput, spatialScratchA, spatialScratchB, SMOOTHING_PASSES);
assert(spatialOutput[76] > spatialOutput[75] && spatialOutput[76] > spatialOutput[77], 'Gaussian smoothing preserves a rounded central peak');
assert(spatialOutput[75] > 0 && spatialOutput[77] > 0, 'Gaussian smoothing shares energy into adjacent bands');
const flatSpatial = new Float32Array(SPECTRUM_BIN_COUNT).fill(1);
smoothSpectrumSpatial(flatSpatial, spatialOutput, spatialScratchA, spatialScratchB, SMOOTHING_PASSES);
assert(Math.abs(spatialOutput[0] - 1) < 1e-6, 'Gaussian smoothing itself preserves a flat signal');
taperSpectrumEdges(spatialOutput);
assert(spatialOutput[0] < spatialOutput[3] && spatialOutput.at(-1) < spatialOutput.at(-4), 'The first and last three displayed bars taper toward zero');

// A real 15–16 kHz tone maps to the last display bars rather than disappearing on the right.
const trebleMagnitude = new Float32Array(fftBinCount);
const binHz = sampleRate / ANALYSER_FFT_SIZE;
for (let bin = Math.floor(15000 / binHz); bin <= Math.ceil(15900 / binHz); bin += 1) trebleMagnitude[bin] = 0.92;
const trebleBands = new Float32Array(SPECTRUM_BIN_COUNT);
fillLogSpectrumTargets(trebleMagnitude, trebleBands, logMap);
assert(trebleBands.slice(-8).some((value) => value > 0.5), 'High-frequency source bins reach the rightmost log bands');
assert(trebleBands.slice(0, -20).every((value) => value === 0), 'Treble-only energy does not leak into unrelated low bands');

// dBFS mapping uses a true range (not AnalyserNode.maxDecibels as a range).
const dbData = new Float32Array([-Infinity, -100, -80, -58, -30, -18]);
const normalized = normalizeFrequencyData(dbData, new Float32Array(dbData.length), sampleRate, ANALYSER_FFT_SIZE, 1.35);
assert.equal(normalized[0], 0, 'Non-finite silence is gated');
assert.equal(normalized[1], 0, 'Digital silence is gated');
assert(normalized[2] > 0 && normalized[2] < normalized[3] && normalized[3] < normalized[4]);
assert(normalized[5] > 0.95, 'A loud bin remains close to full scale');
const lowSensitivity = normalizeFrequencyData(new Float32Array([-82]), new Float32Array(1), sampleRate, ANALYSER_FFT_SIZE, 0.5)[0];
const highSensitivity = normalizeFrequencyData(new Float32Array([-82]), new Float32Array(1), sampleRate, ANALYSER_FFT_SIZE, 2.5)[0];
assert(highSensitivity > lowSensitivity, 'Overall sensitivity shifts the dB response window, not playback volume');
const weightedDb = new Float32Array(1400).fill(-60);
const weightedMagnitude = normalizeFrequencyData(weightedDb, new Float32Array(weightedDb.length), sampleRate, ANALYSER_FFT_SIZE, 1.0);
assert(weightedMagnitude[8] > weightedMagnitude[1024], 'Bass weighting is stronger than the gently attenuated treble at equal dBFS');
const quietHighTone = normalizeFrequencyData(new Float32Array([-89]), new Float32Array(1), sampleRate, ANALYSER_FFT_SIZE, 1.35);
assert(quietHighTone[0] > 0, 'A quiet upper-frequency signal remains measurable after the limited high shelf');

// Check the complete magnitude -> logarithmic targets path for useful detail.
const magnitude = new Float32Array(fftBinCount);
for (let bin = 1; bin < magnitude.length; bin += 1) magnitude[bin] = 0.08 + 0.25 * Math.abs(Math.sin(bin * 0.13)) + 0.15 * Math.abs(Math.sin(bin * 0.031));
const variedBands = new Float32Array(SPECTRUM_BIN_COUNT);
fillLogSpectrumTargets(magnitude, variedBands, logMap);
assert(variedBands.every((value) => Number.isFinite(value) && value >= 0 && value <= 1));
assert(new Set(Array.from(variedBands, (value) => value.toFixed(3))).size > 42, 'Log bands preserve useful source variation');

const averaged = new Float32Array(3);
const history1 = new Float32Array(3);
const history2 = new Float32Array(3);
averageSpectrumFrames(new Float32Array([1, 0.5, 0.25]), averaged, history1, history2);
assert(Math.abs(averaged[0] - 0.62) < 1e-6, 'The first frame is weighted with the Monstercat-style temporal average');
averageSpectrumFrames(new Float32Array([0, 0, 0]), averaged, history1, history2);
assert(averaged[0] > 0.2, 'Short frame history softens isolated gaps without holding bars indefinitely');
const envelope = new Float32Array([0]);
smoothSpectrumEnvelope(envelope, new Float32Array([1]), 1 / 60);
assert(envelope[0] > 0.77 && envelope[0] < 0.79, 'Fast attack uses the 0.78 Monstercat-style interpolation at 60 FPS');
smoothSpectrumEnvelope(envelope, new Float32Array([0]), 1 / 60);
assert(envelope[0] > 0.60 && envelope[0] < 0.65, 'Weighted decay uses the slower 0.20 interpolation at 60 FPS');
// The feature extractor keeps RMS, peak, waveform transients and frequency descriptors.
const timeDomain = new Float32Array(ANALYSER_FFT_SIZE);
for (let i = 0; i < timeDomain.length; i += 1) timeDomain[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
const impulseMagnitude = new Float32Array(fftBinCount);
impulseMagnitude[37] = 0.95;
const previousMagnitude = new Float32Array(fftBinCount);
const waveform = new Float32Array(WAVE_COUNT);
const features = extractAudioFeatures(timeDomain, impulseMagnitude, previousMagnitude, waveform, sampleRate);
assert(features.rms > 0.3 && features.rms < 0.4);
assert(features.peak > 0.45);
assert(features.crestFactor > 1.35 && features.crestFactor < 1.5);
assert(features.spectralCentroidHz > 400 && features.spectralCentroidHz < 500);
assert(features.spectralRolloffHz > 0);
assert(features.spectralFlatness >= 0 && features.spectralFlatness <= 1);
assert(features.zeroCrossingRate > 0.01);
assert(features.spectralFlux > 0);
assert(waveform.some((value) => Math.abs(value) > 0.4), 'The time-domain envelope preserves transient peaks');
const steadyFeatures = extractAudioFeatures(timeDomain, impulseMagnitude, previousMagnitude, waveform, sampleRate);
assert.equal(steadyFeatures.spectralFlux, 0, 'An unchanged frame does not create a fake transient');
const byteFallback = new Uint8Array(timeDomain.length).fill(160);
const byteFeatures = extractAudioFeatures(byteFallback, impulseMagnitude, previousMagnitude, waveform, sampleRate);
assert(byteFeatures.rms > 0.2 && byteFeatures.rms < 0.26, 'Byte time-domain fallback remains supported');

// Heart geometry is finite, smooth, and uses outward normals.
for (const sampleCount of [96, 128, 176]) {
  const contour = createHeartContour(sampleCount);
  assert.equal(contour.length, sampleCount);
  const minY = Math.min(...contour.map((point) => point.y));
  const maxY = Math.max(...contour.map((point) => point.y));
  assert(Math.abs((minY + maxY) * 0.5 - 2.538373785368556) < 0.01, 'Heart path is centred on its true bounding-box midpoint');
  for (const point of contour) {
    assert(Number.isFinite(point.x) && Number.isFinite(point.y));
    assert(Math.abs(Math.hypot(point.nx, point.ny) - 1) < 1e-6);
    assert(point.nx * point.x + point.ny * (point.y - 2.538373785368556) > -1e-6);
  }
}
const gradient = { addColorStop() {} };
const heartCalls = { strokes: 0, fills: 0, ellipses: 0, arcs: 0, clips: 0, waveCurves: 0, linePoints: [] };
const heartCtx = {
  globalAlpha: 1,
  createLinearGradient: () => gradient,
  createRadialGradient: () => gradient,
  save() {}, restore() {}, beginPath() {}, moveTo(x, y) { heartCalls.linePoints.push([x, y]); },
  lineTo(x, y) { heartCalls.linePoints.push([x, y]); }, quadraticCurveTo() { heartCalls.waveCurves += 1; }, clip() { heartCalls.clips += 1; }, closePath() {},
  fill() { heartCalls.fills += 1; }, fillRect() {}, rect() {}, roundRect() {},
  stroke() { heartCalls.strokes += 1; }, arc() { heartCalls.arcs += 1; }, ellipse() { heartCalls.ellipses += 1; }
};
const heart = new HeartVisualizer(heartCtx);
heart.resize(176);
const heartState = {
  smoothBands: new Float32Array(BAND_COUNT).fill(0.36),
  settings: { ...DEFAULTS, quality: 'balanced' },
  energy: 0.6, spectralFlux: 0.25, spectralFlatness: 0.3,
  rms: 0.2, beatPulse: 0.7, mode: 'heart', waveform: Float32Array.from({ length: 160 }, (_, i) => Math.sin(i * 0.28) * 0.65)
};
const contourBeforeAudio = [];
heart.traceHeart(640, 360, 10);
for (const point of heartCalls.linePoints.slice(-177)) contourBeforeAudio.push(point);
heart.draw(heartState, 640, 360, 10, 1000);
const contourAfterAudio = [];
heart.traceHeart(640, 360, 10);
for (const point of heartCalls.linePoints.slice(-177)) contourAfterAudio.push(point);
assert.deepEqual(contourAfterAudio, contourBeforeAudio, 'Heart contour coordinates are identical and do not respond to the current audio frame');
assert(heartCalls.strokes >= 3 && heartCalls.fills >= 1, 'The Heart draws flowing strings and a filled, outlined silhouette');
assert.equal(heartCalls.ellipses, 0, 'The Heart contains no orbit ellipses');
assert.equal(heartCalls.arcs, 0, 'The Heart contains no orbit dots or circular echo rings');
assert(heartCalls.linePoints.length > 176, 'The heart is drawn as a detailed continuous contour');

const wideHeart = new HeartVisualizer(heartCtx);
heartCalls.linePoints.length = 0;
wideHeart.draw({ ...heartState, width: 1280, height: 720 }, 640, 360, 10, 0, 1 / 60);
assert(heartCalls.linePoints.some(([x]) => x < 1) && heartCalls.linePoints.some(([x]) => x > 1279), 'Strings reach both screen edges');

// Spectrum: one bar per real log-frequency band, Monstercat filter and gravity.
const dbBinHz = 48000 / ANALYSER_FFT_SIZE;
const toneDb = (hz, level = -20) => {
  const data = new Float32Array(ANALYSER_FFT_SIZE / 2).fill(-Infinity);
  data[Math.round(hz / dbBinHz)] = level;
  return data;
};
const loudestBar = (values) => values.indexOf(Math.max(...values));
const readOnce = (data, gain = { peakDb: -50 }) => readSpectrumLevels(data, 48000, new Float32Array(64), gain, 1 / 60);

const lowBars = readOnce(toneDb(60));
const midBars = readOnce(toneDb(1000));
const highBars = readOnce(toneDb(10000));
assert(loudestBar(lowBars) < 12 && loudestBar(midBars) > 28 && loudestBar(midBars) < 44 && loudestBar(highBars) > 52,
  'Each tone lands in its own part of the log frequency axis');
assert.equal(Math.max(...readOnce(toneDb(1000, -45))), Math.max(...midBars), 'Auto-gain lifts a quieter track to the same height');
assert.equal(Math.max(...readOnce(new Float32Array(2048).fill(-Infinity))), 0, 'Digital silence stays flat');
assert.equal(Math.max(...readOnce(new Float32Array(2048).fill(-110))), 0, 'Auto-gain does not amplify the noise floor');
assert.equal(Math.max(...readOnce(null)), 0, 'No analyser data means no bars');

const spike = applyMonstercatFilter(new Float32Array([0, 0, 0.9, 0, 0]));
assert(Math.abs(spike[1] - 0.9 / MONSTERCAT_SPREAD) < 1e-6 && Math.abs(spike[4] - 0.9 / MONSTERCAT_SPREAD ** 2) < 1e-6,
  'A peak spreads to both sides, dividing per bar');

function barAfter(fps, seconds, start, target) {
  const heights = new Float32Array([start]);
  const velocities = new Float32Array(1);
  for (let frame = 0; frame < Math.round(fps * seconds); frame += 1) {
    updateBarMotion(heights, velocities, new Float32Array([target]), 1 / fps);
  }
  return heights[0];
}
assert(barAfter(60, 0.15, 0, 1) > 0.9 && barAfter(60, 1, 0, 1) <= 1, 'Bars rise fast without overshoot');
assert(Math.abs(barAfter(30, 0.2, 1, 0) - barAfter(60, 0.2, 1, 0)) < 1e-6, 'Spring motion is frame-rate independent');
assert(1 - barAfter(60, 1 / 60, 1, 0) < barAfter(60, 4 / 60, 1, 0) - barAfter(60, 5 / 60, 1, 0), 'A fall starts gently instead of jerking');

// Kicks flash on a bass onset, then decay while the note holds.
const kickBars = createBarState(64);
const kickState = { spectrumDb: toneDb(60), sampleRate: 48000, settings: DEFAULTS };
updateBarState(kickBars, kickState, 1 / 60);
const onset = kickBars.kick;
for (let frame = 0; frame < 120; frame += 1) updateBarState(kickBars, kickState, 1 / 60);
assert(onset > 0.5 && kickBars.kick < 0.05, 'A kick flashes once and does not stay lit on a held bass note');

const spectrumContext = () => {
  const frame = { bars: [], shadows: [] };
  let path = [];
  return {
    frame,
    globalAlpha: 1, fillStyle: '', globalCompositeOperation: 'source-over',
    shadowBlur: 0, shadowColor: 'transparent',
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    save() {}, restore() {}, rect() {}, fillRect() {},
    moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, stroke() {},
    beginPath() { path = []; },
    roundRect(x, y, width, height) { path.push({ x, y, width, height }); },
    fill() {
      if (!this.shadowBlur) return;
      frame.shadows.push({ blur: this.shadowBlur, color: this.shadowColor });
      frame.bars.push(...path);
    }
  };
};
const spectrumState = (count, db = toneDb(1000)) => ({
  width: 1440, height: 900, sampleRate: 48000, spectrumDb: db, settings: { ...DEFAULTS, spectrumBars: count }
});
for (const count of SPECTRUM_BAR_OPTIONS) {
  const context = spectrumContext();
  const state = spectrumState(count);
  for (let frame = 0; frame < 30; frame += 1) drawSpectrum(spectrumContext(), state, 0, 1 / 60);
  assert.equal(drawSpectrum(context, state, 0, 1 / 60), count, `${count} bars can be selected and rendered`);
  assert.equal(context.frame.bars.length, count, 'Every column is part of the single glowing path');
  assert.equal(context.frame.shadows.length, 1, 'The glow is rendered once for the whole row');
  assert(context.frame.shadows[0].blur >= MIN_GLOW && context.frame.shadows[0].blur <= MAX_GLOW);
  assert(context.frame.shadows[0].color.startsWith('#'), 'Glow colour comes from the Roseglass palette');
  assert.equal(context.shadowBlur, 0, 'Shadow blur is reset after the render pass');
  const heights = context.frame.bars.map((bar) => bar.height);
  assert(Math.max(...heights) > 120 && Math.min(...heights) === MIN_BAR_HEIGHT, 'A tone raises a local hill over a quiet baseline');
}

// The existing palette motion helper remains bounded and keeps its original
// color identity for compatibility with other renderer integrations.
const colorCache = {
  layout: { segments: [ [{ start: 0, end: 3 }], [{ start: 3, end: 6 }], [{ start: 6, end: 9 }] ] },
  shaped: new Float32Array([0.9, 0.8, 0.7, 0.25, 0.2, 0.15, 0.05, 0.08, 0.1]),
  colorMotion: { hueShift: 0, saturation: 1, brightness: 1, glow: 0, bass: 0, mid: 0, treble: 0 }
};
const reactiveColor = updateSpectrumColorMotion(colorCache, 0.8, 1 / 60);
assert(reactiveColor.hueShift < 0, 'Bass-heavy energy nudges the existing palette toward its warmer pink side');
assert(reactiveColor.glow > 0 && reactiveColor.glow < 1, 'Audio energy produces a bounded glow-intensity response');
assert(reactiveColor.hueShift > -SPECTRUM_DSP_CONFIG.maxHueShiftDeg, 'Hue response remains smoothly bounded');

const registry = new VisualizerRegistry();
let resizeCalls = 0;
let drawCalls = 0;
const registeredRenderer = { resize() { resizeCalls += 1; }, draw() { drawCalls += 1; } };
registry.register('heart', registeredRenderer).register('spectrum', registeredRenderer);
registry.resize(128);
registry.draw('spectrum');
assert.equal(resizeCalls, 1, 'A shared renderer is resized only once');
assert.equal(drawCalls, 1);
assert(!registry.has('orbit'), 'The old orbit visualizer mode is removed');

const stack = new EffectStack();
let effectRenders = 0;
let effectDestroyed = 0;
stack.register('test-effect', { render() { effectRenders += 1; }, destroy() { effectDestroyed += 1; } });
stack.render({}, {});
assert.equal(effectRenders, 1);
assert.equal(stack.remove('test-effect'), true);
assert.equal(effectDestroyed, 1);
stack.clear();

// Sakuga VFX stays confined to UI actions and obeys Reduce Motion.
const sakugaCalls = [];
const fakeSakuga = {
  calm: false,
  burst: (...args) => sakugaCalls.push(['burst', ...args]),
  shards: (...args) => sakugaCalls.push(['shards', ...args]),
  puff: (...args) => sakugaCalls.push(['puff', ...args]),
  slash: (...args) => sakugaCalls.push(['slash', ...args])
};
const fakeButton = {
  disabled: false,
  matches: (selector) => selector.includes('.mode-button'),
  getAttribute: () => null,
  getBoundingClientRect: () => ({ left: 10, top: 20, width: 80, height: 32 })
};
assert.equal(triggerSakugaInteraction(fakeButton, { sakugaFx: true, reduceMotion: false }, fakeSakuga), true);
assert(sakugaCalls.some(([name]) => name === 'burst'));
const beforeReduceMotion = sakugaCalls.length;
assert.equal(triggerSakugaInteraction(fakeButton, { sakugaFx: true, reduceMotion: true }, fakeSakuga), false);
assert.equal(sakugaCalls.length, beforeReduceMotion, 'Reduce Motion stops Sakuga UI effects only');

const ambientCalls = { arcs: 0, glowRadii: [] };
const backgroundCtx = {
  globalAlpha: 1, fillStyle: '',
  createRadialGradient(...args) { ambientCalls.glowRadii.push(args[5]); return gradient; },
  fillRect() {}, beginPath() {}, arc() { ambientCalls.arcs += 1; }, fill() {}
};
const background = new BackgroundRenderer(backgroundCtx);
background.draw({ width: 800, height: 600, rms: 0.3, beatPulse: 0, settings: { quality: 'balanced', reduceMotion: true } }, 1000);
const idleGlowRadius = ambientCalls.glowRadii.at(-1);
background.draw({ width: 800, height: 600, rms: 0.3, beatPulse: 1, settings: { quality: 'balanced', reduceMotion: true } }, 1016);
assert(ambientCalls.glowRadii.at(-1) > idleGlowRadius, 'The existing background bloom expands subtly on a beat without adding a new visual layer');
assert.equal(ambientCalls.arcs, 0, 'Reduce Motion suppresses ambient UI particles');

console.log('1812 visualizer tests: PASS');
console.log('- 4096-point FFT for Heart/features plus normalized bass, mid and overall macro energies');
console.log('- Monstercat-style Spectrum: log bands, auto-gain, neighbour smoothing and spring motion');
console.log('- RMS, peak, waveform envelope, centroid, rolloff, flatness, zero-crossing and spectral flux');
console.log('- Heart keeps a fixed, centred shape with mirrored flowing strings and no central wordmark');
console.log('- Reduce Motion disables Sakuga/Anime interface motion; audio visualizers remain independent');
