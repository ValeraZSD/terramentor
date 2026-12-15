// The screen teacher's microphone: 100 ms of samples at a time to the page
// (src/components/live/useLiveTeacher.ts), which turns them into the 16 kHz
// 16-bit audio the engine hears. A plain file: an audio worklet is loaded by
// address, outside the bundle.
class LiveMic extends AudioWorkletProcessor {
    constructor() {
        super();
        this.size = Math.round(sampleRate / 10);
        this.buf = new Float32Array(this.size);
        this.n = 0;
    }

    process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (ch) {
            for (let i = 0; i < ch.length; i++) {
                this.buf[this.n++] = ch[i];
                if (this.n === this.size) {
                    this.port.postMessage(this.buf, [this.buf.buffer]);
                    this.buf = new Float32Array(this.size);
                    this.n = 0;
                }
            }
        }
        return true;
    }
}

registerProcessor('live-mic', LiveMic);
