/* AudioWorklet wrapper around the Mikey DSP core. */
import { MikeyDenoiser } from './dsp.js';

class MikeyProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = typeof sampleRate === 'number' ? sampleRate : 48000;
    this.denoiser = new MikeyDenoiser({ sampleRate: sr, strength: 1 });
    this.frame = 0;
    this.port.onmessage = (event) => this.handle(event.data || {});
    this.port.postMessage({
      type: 'ready',
      sampleRate: sr,
      latencySamples: this.denoiser.fftSize - this.denoiser.hop,
    });
  }

  handle(msg) {
    if (msg.type === 'strength') this.denoiser.setStrength(msg.value);
    else if (msg.type === 'bypass') this.denoiser.setBypass(msg.value);
    else if (msg.type === 'autoLevel') this.denoiser.setAutoLevel(msg.value);
    else if (msg.type === 'reset') this.denoiser.reset();
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const input = inputs[0] && inputs[0][0];

    if (!input) {
      for (const ch of output) ch.fill(0);
      return true;
    }

    this.denoiser.processBlock(input, output[0]);
    // mono engine -> all output channels
    for (let c = 1; c < output.length; c++) output[c].set(output[0]);

    if (++this.frame % 8 === 0) {
      const m = this.denoiser.getMeters();
      this.port.postMessage({ type: 'meters', inDb: m.inDb, outDb: m.outDb, nrDb: m.nrDb });
    }
    return true;
  }
}

registerProcessor('mikey-noise', MikeyProcessor);
