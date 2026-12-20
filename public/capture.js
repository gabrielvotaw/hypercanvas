// The AudioContext resamples to 16 kHz. Send 100 ms blocks to the phrase detector.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1600);
    this.used = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.block.slice(0, this.used));
      this.port.postMessage(null);
      this.done = true;
    };
  }
  process(inputs) {
    if (this.done) return false;
    for (const sample of inputs[0][0] ?? []) {
      this.block[this.used++] = sample;
      if (this.used === this.block.length) {
        this.port.postMessage(this.block);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
