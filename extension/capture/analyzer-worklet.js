/* SPDX-License-Identifier: GPL-3.0-only */
/* Local AudioWorklet: forwards short PCM windows only to the local content script. */

class OneEightOneTwoAudioTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requestedSize = options.processorOptions && options.processorOptions.frameSize;
    this.frameSize = Number.isInteger(requestedSize) && requestedSize >= 512
      ? requestedSize
      : 2048;
    this.buffer = new Float32Array(this.frameSize);
    this.writeIndex = 0;
    this.active = true;

    this.port.onmessage = (event) => {
      if (event.data && event.data.type === "STOP") {
        this.active = false;
        this.port.close();
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (output) {
      for (const channel of output) channel.fill(0);
    }

    if (!this.active) return false;

    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;

    const left = input[0];
    const right = input[1] || left;
    const frameLength = left.length;

    for (let index = 0; index < frameLength; index += 1) {
      this.buffer[this.writeIndex] = (left[index] + right[index]) * 0.5;
      this.writeIndex += 1;

      if (this.writeIndex === this.frameSize) {
        const frame = this.buffer;
        this.buffer = new Float32Array(this.frameSize);
        this.writeIndex = 0;
        this.port.postMessage({ type: "PCM_FRAME", samples: frame }, [frame.buffer]);
      }
    }

    return true;
  }
}

registerProcessor("1812-audio-tap", OneEightOneTwoAudioTap);
