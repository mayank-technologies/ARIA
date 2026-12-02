import { useMiraStore } from "../store/useMiraStore";

export class AudioStreamer {
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private zeroGainNode: GainNode | null = null;
  private onAudioChunkCallback: ((base64Data: string) => void) | null = null;
  private onSpeechDetectedCallback: ((rms: number) => void) | null = null;

  // Adaptive ambient calibration state
  private calibrationSamples: number[] = [];
  private isCalibrating = true;
  private noiseFloor = 0.012;
  private consecutiveSpeechFrames = 0;
  private lastBargeInSentAt = 0;

  constructor(
    onAudioChunk: (base64Data: string) => void,
    onSpeechDetected?: (rms: number) => void
  ) {
    this.onAudioChunkCallback = onAudioChunk;
    this.onSpeechDetectedCallback = onSpeechDetected || null;
  }

  /**
   * Explicitly triggers fresh ambient mic calibration (called on connect or user request)
   */
  recalibrate() {
    this.calibrationSamples = [];
    this.isCalibrating = true;
    this.noiseFloor = 0.012;
    useMiraStore.getState().setVoiceTelemetry({ micCalibrating: true, noiseFloor: this.noiseFloor });
  }

  /**
   * Starts capturing microphone audio at 16000Hz and converting to PCM 16-bit
   */
  async start() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Microphone capture API unavailable in this environment.");
      }

      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: 16000,
      });
      if (this.audioContext.state === "suspended") {
        await this.audioContext.resume().catch(() => {});
      }

      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.processorNode = this.audioContext.createScriptProcessor(512, 1, 1);
      // Zero-gain sink keeps ScriptProcessor ticking without echoing mic audio into local speakers
      this.zeroGainNode = this.audioContext.createGain();
      this.zeroGainNode.gain.value = 0;
      this.recalibrate();

      this.processorNode.onaudioprocess = (e) => {
        const store = useMiraStore.getState();
        if (store.isMuted) {
          store.setInputVolume(0);
          store.setVoiceTelemetry({ voiceActivity: false });
          this.consecutiveSpeechFrames = 0;
          return;
        }

        const inputChannel = e.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < inputChannel.length; i++) {
          sum += inputChannel[i] * inputChannel[i];
        }
        const rms = Math.sqrt(sum / inputChannel.length);

        // Fast adaptive noise floor calibration (12 frames ≈ 380ms baseline)
        if (this.isCalibrating) {
          this.calibrationSamples.push(rms);
          if (this.calibrationSamples.length >= 12) {
            const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
            const median = sorted[Math.floor(sorted.length * 0.6)];
            this.noiseFloor = Math.max(0.008, Math.min(0.075, median * 1.15));
            this.isCalibrating = false;
            store.setVoiceTelemetry({ micCalibrating: false, noiseFloor: this.noiseFloor });
          }
        } else if (rms < this.noiseFloor * 1.8) {
          // Slow continuous floor drift tracking during ambient silence
          this.noiseFloor = this.noiseFloor * 0.985 + Math.max(0.008, rms) * 0.015;
        }

        const speechThreshold = Math.max(0.022, this.noiseFloor * 2.6);
        const isSpeechFrame = rms > speechThreshold;

        if (isSpeechFrame) {
          this.consecutiveSpeechFrames += 1;
        } else {
          this.consecutiveSpeechFrames = 0;
        }

        const voiceActive = this.consecutiveSpeechFrames >= 2;
        if (store.voiceActivity !== voiceActive) {
          store.setVoiceTelemetry({ voiceActivity: voiceActive, noiseFloor: this.noiseFloor });
        }

        // Sustained speech onset while assistant is speaking -> trigger natural barge-in
        const now = Date.now();
        if (
          this.consecutiveSpeechFrames >= 2 &&
          this.onSpeechDetectedCallback &&
          now - this.lastBargeInSentAt > 350
        ) {
          this.lastBargeInSentAt = now;
          this.onSpeechDetectedCallback(rms);
        }

        store.setInputVolume(Math.min(1, rms * 4));

        const pcmBuffer = this.float32ToPCM16(inputChannel);
        const base64Audio = this.arrayBufferToBase64(pcmBuffer);

        if (this.onAudioChunkCallback) {
          this.onAudioChunkCallback(base64Audio);
        }
      };

      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.zeroGainNode);
      this.zeroGainNode.connect(this.audioContext.destination);

      console.log("[AudioStreamer] Microphone streaming capture started at 16kHz (zero-gain isolated)");
    } catch (err) {
      console.error("[AudioStreamer] Failed to start microphone capture:", err);
      throw err;
    }
  }

  /**
   * Stop capturing audio
   */
  stop() {
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
      this.processorNode = null;
    }
    if (this.zeroGainNode) {
      this.zeroGainNode.disconnect();
      this.zeroGainNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext && this.audioContext.state !== "closed") {
      this.audioContext.close();
      this.audioContext = null;
    }
    const store = useMiraStore.getState();
    store.setInputVolume(0);
    store.setVoiceTelemetry({ micCalibrating: false, voiceActivity: false });
    console.log("[AudioStreamer] Microphone streaming capture stopped");
  }

  private float32ToPCM16(float32Array: Float32Array): ArrayBuffer {
    const buffer = new ArrayBuffer(float32Array.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      const val = s < 0 ? s * 0x8000 : s * 0x7fff;
      view.setInt16(i * 2, val, true);
    }
    return buffer;
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    let binary = "";
    const bytes = new Uint8Array(buffer);
    const chunkSize = 1024;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, sub as unknown as number[]);
    }
    return btoa(binary);
  }
}
