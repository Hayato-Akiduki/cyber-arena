/**
 * CYBER ARENA // 3D FPS Survival
 * Built with Three.js + Web Audio API Synthesizer
 */

if (typeof THREE === 'undefined') {
  const errEl = document.createElement('div');
  errEl.style.cssText = 'position:fixed;inset:0;z-index:999;display:flex;align-items:center;justify-content:center;background:#05070e;color:#ff0055;font:700 18px/1.6 sans-serif;text-align:center;padding:24px;';
  errEl.textContent = 'Three.js の読み込みに失敗しました。ネットワーク接続を確認してページを再読み込みしてください。';
  document.body.appendChild(errEl);
  throw new Error('Three.js failed to load');
}

// ==================== SOUND SYNTHESIZER (Web Audio API) ====================
class SoundFX {
  constructor() {
    this.ctx = null;
    this.bgmGain = null;
    this.bgmFilter = null;
    this.sfxBus = null;
    this.sfxGain = null;
    this.noiseBuffer = null;
    this.bgmVolume = 0.7;
    this.sfxVolume = 0.8;
    this.bgmMuted = false;
    this.bgmPlaying = false;
    this.bgmStep = 0;
    this.nextNoteTime = 0;
    this.bgmTimer = null;
    this.bpm = 136;
    this.intenseMode = true; // true during combat, false during shop/intermission

    // Music track; the synthesized loop below is only the fallback if it can't be played
    this.trackUrl = 'assets/kinetic_breach.mp3';
    this.track = null;        // HTMLAudioElement
    this.trackRouted = false; // true when the track goes through bgmFilter/bgmGain
    this.trackFailed = false;
    this.synthPlaying = false;
  }

  // The track is mastered much louder than the synth voices, so it gets its own scale
  getBgmGainTarget() {
    if (this.bgmMuted) return 0;
    return this.bgmVolume * (this.trackFailed ? 0.42 : 0.55);
  }

  ensureTrack() {
    if (this.track || this.trackFailed) return;
    const audio = new Audio(this.trackUrl);
    audio.loop = true;
    audio.preload = 'auto';
    audio.addEventListener('error', () => this.fallbackToSynth());
    this.track = audio;

    // Over http(s) route through Web Audio so the shop low-pass filter applies.
    // From file:// the element would be treated as cross-origin and output silence, so play it directly.
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        this.ctx.createMediaElementSource(audio).connect(this.bgmFilter);
        this.trackRouted = true;
      } catch (err) {
        this.trackRouted = false;
      }
    }
    this.applyTrackVolume();
  }

  applyTrackVolume() {
    // Routed tracks are controlled by bgmGain; direct playback uses the element volume
    if (this.track) this.track.volume = this.trackRouted ? 1 : Math.min(1, this.getBgmGainTarget());
  }

  fallbackToSynth() {
    if (this.trackFailed) return;
    this.trackFailed = true;
    if (this.track) this.track.pause();
    this.track = null;
    this.setBgmVolume(this.bgmVolume);
    this.setBgmIntensity(this.intenseMode);
    if (this.bgmPlaying) this.startSynth();
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      // Master filter & gain for BGM
      this.bgmFilter = this.ctx.createBiquadFilter();
      this.bgmFilter.type = 'lowpass';
      this.bgmFilter.frequency.value = this.trackFailed ? 3600 : 20000;

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = this.getBgmGainTarget();

      this.bgmFilter.connect(this.bgmGain);
      this.bgmGain.connect(this.ctx.destination);

      // Dynamics compressor + master gain for SFX so simultaneous hits/explosions don't clip
      this.sfxBus = this.ctx.createDynamicsCompressor();
      this.sfxBus.threshold.value = -10;
      this.sfxBus.knee.value = 12;
      this.sfxBus.ratio.value = 6;
      this.sfxBus.attack.value = 0.003;
      this.sfxBus.release.value = 0.12;

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;

      this.sfxBus.connect(this.sfxGain);
      this.sfxGain.connect(this.ctx.destination);

      // Shared white-noise buffer reused across gunshots, explosions, snare & hi-hat
      const noiseLen = Math.floor(this.ctx.sampleRate * 1.0);
      this.noiseBuffer = this.ctx.createBuffer(1, noiseLen, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  setBgmVolume(vol) {
    this.bgmVolume = Math.max(0, Math.min(1, vol));
    if (this.bgmGain && this.ctx) {
      this.bgmGain.gain.setTargetAtTime(this.getBgmGainTarget(), this.ctx.currentTime, 0.05);
    }
    this.applyTrackVolume();
  }

  setSfxVolume(vol) {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume, this.ctx.currentTime, 0.03);
    }
  }

  toggleBgmMute() {
    this.bgmMuted = !this.bgmMuted;
    this.setBgmVolume(this.bgmVolume);
    return !this.bgmMuted;
  }

  setBgmIntensity(intense) {
    this.intenseMode = intense;
    if (this.bgmFilter && this.ctx) {
      // Mellow low-pass filter during intermission/shop, full brightness during combat
      // (fully open for the music track, which is already mixed)
      const cutoff = intense ? (this.trackFailed ? 3600 : 20000) : 850;
      this.bgmFilter.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, 0.25);
    }
  }

  startBGM() {
    this.init();
    if (this.bgmPlaying) return;
    this.bgmPlaying = true;

    this.ensureTrack();
    if (this.track) {
      this.track.currentTime = 0;
      const playing = this.track.play();
      // AbortError (paused right away) is harmless; any other failure falls back to synth instead of staying silent
      if (playing && typeof playing.catch === 'function') {
        playing.catch(err => {
          if (!err || err.name !== 'AbortError') this.fallbackToSynth();
        });
      }
    } else {
      this.startSynth();
    }
  }

  startSynth() {
    if (this.synthPlaying) return;
    this.synthPlaying = true;
    this.bgmStep = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    this.scheduleBGM();
  }

  stopBGM() {
    this.bgmPlaying = false;
    this.synthPlaying = false;
    if (this.track) this.track.pause();
    if (this.bgmTimer) {
      clearTimeout(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  scheduleBGM() {
    if (!this.synthPlaying || !this.ctx) return;
    const secondsPer16th = (60 / this.bpm) / 4;

    // Timers are throttled in background tabs; skip missed notes instead of playing them all at once
    if (this.nextNoteTime < this.ctx.currentTime) {
      const missed = Math.ceil((this.ctx.currentTime - this.nextNoteTime) / secondsPer16th);
      this.bgmStep = (this.bgmStep + missed) % 64;
      this.nextNoteTime += missed * secondsPer16th;
    }

    while (this.nextNoteTime < this.ctx.currentTime + 0.12) {
      this.playBgmStep(this.bgmStep, this.nextNoteTime, secondsPer16th);
      this.nextNoteTime += secondsPer16th;
      this.bgmStep = (this.bgmStep + 1) % 64; // 4-bar loop (64 sixteenth notes)
    }

    this.bgmTimer = setTimeout(() => this.scheduleBGM(), 25);
  }

  midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  playBgmStep(step, time, stepDur) {
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;

    // Root progression in E minor: E -> C -> D -> B
    const bassRoots = [40, 36, 38, 35]; // E2, C2, D2, B1
    const root = bassRoots[bar];

    // 1. Driving 16th-note Cyberpunk Rolling Bass
    const octaveShift = (stepInBar % 2 === 1) ? 12 : 0;
    const bassNote = root + octaveShift;
    this.triggerBass(this.midiToFreq(bassNote), time, stepDur * 0.85);

    // 2. Drums (Kick on 0, 4, 8, 12; Snare on 4, 12; Hi-hat on offbeats)
    if (stepInBar % 4 === 0) {
      this.triggerKick(time);
    }
    if (this.intenseMode) {
      if (stepInBar === 4 || stepInBar === 12) {
        this.triggerSnare(time);
      }
      if (stepInBar % 2 === 1) {
        this.triggerHat(time, stepInBar === 3 || stepInBar === 11 ? 0.09 : 0.04);
      }
    }

    // 3. Cyberpunk Synth Lead / Arpeggio
    const arpPatterns = [
      [64, 67, 71, 74, 71, 67, 64, 67], // Em7
      [60, 64, 67, 71, 67, 64, 60, 64], // Cmaj7
      [62, 66, 69, 74, 69, 66, 62, 66], // D
      [59, 63, 66, 71, 66, 63, 71, 75]  // B7
    ];

    if (stepInBar % 2 === 0) {
      const arpNote = arpPatterns[bar][(stepInBar / 2) % 8];
      this.triggerArp(this.midiToFreq(arpNote), time, stepDur * 1.6);
    }
  }

  triggerBass(freq, time, dur) {
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(950, time);
    filter.frequency.exponentialRampToValueAtTime(160, time + dur);
    filter.Q.value = 4.0;

    gain.gain.setValueAtTime(0.28, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.bgmFilter);

    osc.start(time);
    osc.stop(time + dur);
  }

  triggerKick(time) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, time);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.13);

    gain.gain.setValueAtTime(0.55, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);

    osc.connect(gain);
    gain.connect(this.bgmFilter);
    osc.start(time);
    osc.stop(time + 0.16);
  }

  triggerSnare(time) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(400, time);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.26, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.12);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.bgmFilter);
    noise.start(time);
    noise.stop(time + 0.12);
  }

  triggerHat(time, dur) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(6500, time);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.11, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.bgmFilter);
    noise.start(time);
    noise.stop(time + dur);
  }

  triggerArp(freq, time, dur) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, time);

    gain.gain.setValueAtTime(0.09, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(gain);
    gain.connect(this.bgmFilter);
    osc.start(time);
    osc.stop(time + dur);
  }

  playShoot(type) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const isKnife = type === 'knife';
    const noiseDur = isKnife ? 0.16 : type === 'sniper' ? 0.24 : 0.11;

    // Noise burst for gunshot punch (reuses shared buffer)
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(type === 'shotgun' ? 600 : type === 'sniper' ? 1200 : 900, now);

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(isKnife ? 0.13 : type === 'AR' ? 0.22 : 0.38, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + noiseDur);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.sfxBus);
    noise.start(now);
    noise.stop(now + noiseDur);
    if (isKnife) return;

    // Laser / Sci-fi punch oscillator
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    if (type === 'AR') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(70, now + 0.09);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.09);
    } else if (type === 'shotgun') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.18);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.18);
    } else if (type === 'sniper') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(780, now);
      osc.frequency.exponentialRampToValueAtTime(55, now + 0.26);
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.26);
    } else if (type === 'launcher') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.32);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.32);
    }
  }

  playExplosion() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const dur = 0.55;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(65, now + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.65, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    noise.start(now);
    noise.stop(now + dur);

    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + 0.45);
    subGain.gain.setValueAtTime(0.5, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    sub.connect(subGain);
    subGain.connect(this.sfxBus);
    sub.start(now);
    sub.stop(now + 0.45);
  }

  playHit(isHeadshot) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isHeadshot ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(isHeadshot ? 1350 : 620, now);
    if (isHeadshot) {
      osc.frequency.setValueAtTime(1850, now + 0.04);
    }
    gain.gain.setValueAtTime(isHeadshot ? 0.28 : 0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isHeadshot ? 0.14 : 0.07));
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + (isHeadshot ? 0.14 : 0.07));
  }

  playKill() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(1040, now + 0.12);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  playReload() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.setValueAtTime(420, now + 0.08);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  playJumpPad() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.28);
    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  playHurt() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.linearRampToValueAtTime(60, now + 0.18);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playBuy() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(990, now + 0.07);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playSlide() {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const dur = 0.28;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(320, now + dur);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    noise.start(now);
    noise.stop(now + dur);
  }

  playLand(impactSpeed = 12) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const intensity = Math.min(1, Math.max(0.25, impactSpeed / 24));
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.11);
    gain.gain.setValueAtTime(0.22 * intensity, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playFootstep(isSprinting = false, alternate = false) {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const pitchMod = alternate ? 1.08 : 0.93;

    // Subtle low metallic floor thump
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime((isSprinting ? 118 : 96) * pitchMod, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.055);
    oscGain.gain.setValueAtTime(isSprinting ? 0.095 : 0.06, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(oscGain);
    oscGain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.065);

    // Crisp short boot tap using shared noise buffer
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime((isSprinting ? 1450 : 1050) * pitchMod, now);
    filter.Q.value = 1.4;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(isSprinting ? 0.065 : 0.038, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.sfxBus);
    noise.start(now);
    noise.stop(now + 0.05);
  }

  playCharge(isBoss = false) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const dur = isBoss ? 0.52 : 0.36;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isBoss ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(isBoss ? 190 : 320, now);
    osc.frequency.exponentialRampToValueAtTime(isBoss ? 720 : 880, now + dur);
    gain.gain.setValueAtTime(0.015, now);
    gain.gain.linearRampToValueAtTime(isBoss ? 0.14 : 0.08, now + dur * 0.85);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + dur);
  }
}

const sfx = new SoundFX();

// Cached DOM references for hot-loop HUD updates (avoids per-frame getElementById)
const HUD = {
  waveNum: document.getElementById('wave-num'),
  enemiesLeft: document.getElementById('enemies-left'),
  scoreVal: document.getElementById('score-val'),
  bestScoreVal: document.getElementById('best-score-val'),
  creditsVal: document.getElementById('credits-val'),
  hpBar: document.getElementById('hp-bar'),
  hpText: document.getElementById('hp-text'),
  staminaBar: document.getElementById('stamina-bar'),
  staminaText: document.getElementById('stamina-text'),
  grenadeBar: document.getElementById('grenade-bar'),
  grenadeText: document.getElementById('grenade-text'),
  comboVal: document.getElementById('combo-val'),
  comboBar: document.getElementById('combo-bar'),
  reloadBarWrap: document.getElementById('reload-bar-wrap'),
  reloadBar: document.getElementById('reload-bar'),
  moveState: document.getElementById('move-state'),
  speedLines: document.getElementById('speed-lines'),
  intermissionTimer: document.getElementById('intermission-timer'),
  reviveTag: document.getElementById('revive-tag'),
  contractTag: document.getElementById('contract-tag'),
  weaponName: document.getElementById('weapon-name'),
  ammoDisplay: document.getElementById('ammo-display'),
  ammoCurrent: document.getElementById('ammo-current'),
  ammoMax: document.getElementById('ammo-max'),
  damageOverlay: document.getElementById('damage-overlay'),
  healOverlay: document.getElementById('heal-overlay'),
  damageIndicators: document.getElementById('damage-indicators'),
  damageNumbers: document.getElementById('damage-numbers'),
  killFeed: document.getElementById('kill-feed'),
  hitmarker: document.getElementById('hitmarker'),
  announcement: document.getElementById('announcement')
};

const hudCache = {
  grenadePct: -1,
  grenadeText: '',
  comboVal: '',
  comboPct: -1,
  reloadPct: -1,
  moveState: '',
  speedLines: '',
  stamPct: -1,
  intermissionText: '',
  hpPct: -1,
  hpText: ''
};

function resetHudCache() {
  hudCache.grenadePct = -1;
  hudCache.grenadeText = '';
  hudCache.comboVal = '';
  hudCache.comboPct = -1;
  hudCache.reloadPct = -1;
  hudCache.moveState = '';
  hudCache.speedLines = '';
  hudCache.stamPct = -1;
  hudCache.intermissionText = '';
  hudCache.hpPct = -1;
  hudCache.hpText = '';
}

// ==================== WEAPON CONFIGURATIONS ====================
const BASE_WEAPONS = [
  {
    id: 'AR',
    name: 'PULSE AR-55',
    damage: 24,
    headshotMult: 2.0,
    fireRate: 0.105, // seconds between shots
    magSize: 32,
    reloadTime: 1.4,
    pellets: 1,
    spread: 0.014,
    adsSpread: 0.003,
    adsFov: 52,
    auto: true,
    color: 0x00f0ff,
    recoilPitch: 0.012
  },
  {
    id: 'shotgun',
    name: 'TITAN SG-8',
    damage: 18,
    headshotMult: 1.75,
    fireRate: 0.68,
    magSize: 8,
    reloadTime: 1.9,
    pellets: 8,
    spread: 0.075,
    adsSpread: 0.045,
    adsFov: 60,
    auto: false,
    color: 0xff9900,
    recoilPitch: 0.045
  },
  {
    id: 'sniper',
    name: 'VALKYRIE SR-99',
    damage: 115,
    headshotMult: 2.5,
    fireRate: 0.95,
    magSize: 6,
    reloadTime: 2.1,
    pellets: 1,
    spread: 0.035,
    adsSpread: 0.0002,
    adsFov: 24,
    auto: false,
    color: 0xff0055,
    recoilPitch: 0.055,
    scoped: true
  },
  {
    id: 'launcher',
    name: 'PLASMA RL-4',
    damage: 155,
    fireRate: 0.9,
    magSize: 2,
    reloadTime: 3.6,
    pellets: 1,
    spread: 0.005,
    adsSpread: 0.001,
    adsFov: 58,
    auto: false,
    color: 0x00ff88,
    recoilPitch: 0.06,
    explosive: true,
    blastRadius: 8.5,
    projectileSpeed: 46
  }
];

const ANDROID_LIGHT_COLOR = 0xc376ff;
const KNIFE_INDEX = BASE_WEAPONS.length;
const KNIFE = {
  id: 'knife', name: 'COMBAT KNIFE', damage: 75, headshotMult: 1,
  fireRate: 0.45, magSize: 0, pellets: 1, spread: 0, auto: false,
  color: ANDROID_LIGHT_COLOR, meleeRange: 3.2
};

// ==================== SAVED SCORES ====================
// localStorage can throw (blocked site data, some private modes), so every access is guarded
const STORAGE_KEYS = { best: 'cyber_arena_best_score', records: 'cyber_arena_records', settings: 'cyber_arena_settings' };
const MAX_RECORDS = 5;

function storageGet(key) {
  try { return localStorage.getItem(key); } catch (err) { return null; }
}

function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (err) { /* scores just won't persist */ }
}

function loadRecords() {
  try {
    const list = JSON.parse(storageGet(STORAGE_KEYS.records) || '[]');
    return Array.isArray(list) ? list.filter(r => r && Number.isFinite(r.score)).slice(0, MAX_RECORDS) : [];
  } catch (err) {
    return [];
  }
}

// Inserts this run into the top list; returns its rank index, or -1 if it didn't place
function saveRecord(entry) {
  const records = loadRecords();
  records.push(entry);
  records.sort((a, b) => b.score - a.score);
  const top = records.slice(0, MAX_RECORDS);
  storageSet(STORAGE_KEYS.records, JSON.stringify(top));
  return top.indexOf(entry);
}

// ==================== MAIN GAME STATE ====================
const ARENA_HALF = 55; // 110x110 arena
const AUTO_REPAIR_HP_PER_LEVEL = 1.9;
const CHEAT_DAMAGE_MULT = 4;

const game = {
  running: false,
  paused: false,
  inShop: false,
  gameOver: false,
  inShootingRange: false,
  cheatMode: false,
  sensitivity: 1.0,
  adsSensitivity: 0.5,
  shakeStrength: 1,
  flashStrength: 1,
  invertY: false,

  // Wave & Score
  wave: 1,
  enemiesRemainingToSpawn: 0,
  spawnTimer: 0,
  intermission: false,
  intermissionTimer: 0,
  score: 0,
  bestScore: Math.max(
    parseInt(storageGet(STORAGE_KEYS.best) || '0', 10) || 0,
    (loadRecords()[0] || { score: 0 }).score
  ),
  runStartBest: 0, // best score before this run, to detect a new record at game over
  credits: 100,
  totalKills: 0,
  headshotKills: 0,
  comboCount: 0,
  comboTimer: 0,
  comboMaxTime: 4.5,
  shakeIntensity: 0,

  // Player stats & upgrades
  player: {
    pos: new THREE.Vector3(0, 2.2, 22),
    vel: new THREE.Vector3(),
    yaw: 0,
    pitch: 0,
    recoilOffset: 0,
    radius: 0.85,
    eyeHeight: 2.2,
    currentEyeHeight: 2.2,
    hp: 100,
    maxHp: 100,
    stamina: 100,
    maxStamina: 100,
    grenadeCooldown: 0,
    grenadeMaxCooldown: 7.0,
    onGround: false,
    isSprinting: false,
    isSliding: false,
    airSlideBoost: false,
    slideTimer: 0,
    slideDir: new THREE.Vector3(),
    isAds: false,
    currentWeaponIdx: 0,
    lastGunIdx: 0,
    weapons: [],
    fireCooldown: 0,
    isReloading: false,
    reloadTimer: 0,
    // Upgrade multipliers
    dmgMult: 1.0,
    fireRateMult: 1.0,
    reloadSpeedMult: 1.0,
    moveSpeedMult: 1.0,
    hpRegenLevel: 0,
    reviveTokens: 0,
    invulnTimer: 0,
    reviveBlastPending: false,
    sprintExhausted: false,
    stepTimer: 0,
    stepAlt: false
  },

  upgrades: {
    dmg: { level: 0, max: 8, baseCost: 120, costStep: 90, name: '高出力バレル (攻撃力 +15%)', desc: '全武器＆グレネードの威力を15%増加させます' },
    firerate: { level: 0, max: 5, baseCost: 140, costStep: 110, name: '高速トリガー＆装填 (連射・リロード +12%)', desc: '連射速度・リロード・グレネード冷却を12%向上させます' },
    maxhp: { level: 0, max: 6, baseCost: 100, costStep: 80, name: 'ナノアーマー増設 (最大HP +30 & 回復)', desc: '最大HPを+30増やし、その場でHPを50回復します' },
    speed: { level: 0, max: 4, baseCost: 110, costStep: 90, name: 'オーバードライブ脚部 (移動速度 +8%)', desc: '歩行・ダッシュ・スライディング速度を強化します' },
    regen: { level: 0, max: 4, baseCost: 160, costStep: 130, name: 'オートリペア回路 (HP自動回復)', desc: '戦闘中も毎秒少しずつHPが自動回復します' },
    heal: { level: 0, max: 999, baseCost: 75, costStep: 45, name: '緊急メディキット (HP全回復)', desc: '即座にHPを100%まで完全回復します（購入ごとに値上がり）' },
    // Endless credit sinks for the late game
    overclock: { level: 0, max: 999, baseCost: 300, costMult: 1.4, showLevel: true, name: 'オーバークロック (攻撃力 +4% / 上限なし)', desc: '全武器＆グレネードの威力を+4%。何度でも購入できますが、購入ごとに価格が1.4倍になります' },
    revive: { level: 0, max: 999, baseCost: 1500, costStep: 1000, name: '復活チップ (エクストラライフ)', desc: '死亡時にHP50%でその場で復活し、周囲の敵を吹き飛ばします（所持上限1個・購入ごとに値上がり）' },
    contract: { level: 0, max: 999, name: 'ハイリスク契約', desc: '' }
  },

  // High-risk contract: deposit is paid up front, returned x2.5 on clearing the contracted wave
  contract: {
    pending: false, // bought, applies to the next wave that starts
    active: false,  // the current wave is under contract
    deposit: 0,
    elitesToSpawn: 0
  }
};

const CONTRACT_PAYOUT_MULT = 2.5;
const ELITE = { hpMult: 2.2, speedMult: 1.15, damageMult: 1.4, rewardMult: 3, color: 0xffc400 };

function getContractDeposit() {
  return 200 + game.wave * 40;
}

function getContractEliteCount(waveNum) {
  return 3 + Math.floor(waveNum / 3);
}

// ==================== THREE.JS SCENE SETUP ====================
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050814);
scene.fog = new THREE.FogExp2(0x050814, 0.0085);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 250);
scene.add(camera);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.id = 'game-canvas';
document.body.appendChild(renderer.domElement);

// Lighting
const ambientLight = new THREE.AmbientLight(0x405580, 0.85);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0x99ddff, 0.9);
dirLight.position.set(35, 65, 25);
dirLight.castShadow = true;
dirLight.shadow.mapSize.width = 2048;
dirLight.shadow.mapSize.height = 2048;
dirLight.shadow.camera.near = 10;
dirLight.shadow.camera.far = 160;
const d = 65;
dirLight.shadow.camera.left = -d;
dirLight.shadow.camera.right = d;
dirLight.shadow.camera.top = d;
dirLight.shadow.camera.bottom = -d;
scene.add(dirLight);

// Point lights for cyberpunk vibe
const neonLight1 = new THREE.PointLight(0x00f0ff, 1.5, 45);
neonLight1.position.set(0, 12, 0);
scene.add(neonLight1);

// ==================== ARENA GEOMETRY & OBSTACLES ====================
const obstacles = []; // { minX, maxX, minZ, maxZ, maxY, mesh }
const shootableMeshes = []; // Walls + floor for raycast obstruction
const jumpPads = []; // { x, z, radius }
const pickups = []; // { mesh, type, x, z, bobPhase }

function createGridTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0a0f1d';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#00f0ff';
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.25;
  ctx.strokeRect(0, 0, 256, 256);
  ctx.globalAlpha = 0.08;
  ctx.beginPath();
  ctx.moveTo(128, 0); ctx.lineTo(128, 256);
  ctx.moveTo(0, 128); ctx.lineTo(256, 128);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(28, 28);
  return tex;
}

function buildArena() {
  // Floor
  const floorGeo = new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2);
  const floorMat = new THREE.MeshStandardMaterial({
    map: createGridTexture(),
    roughness: 0.6,
    metalness: 0.3
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  shootableMeshes.push(floor);

  // Outer Perimeter Walls
  const wallHeight = 12;
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x10182c,
    roughness: 0.4,
    metalness: 0.5
  });
  const neonTrimMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff });

  const wallConfigs = [
    { x: 0, z: -ARENA_HALF, w: ARENA_HALF * 2, d: 2 },
    { x: 0, z: ARENA_HALF, w: ARENA_HALF * 2, d: 2 },
    { x: -ARENA_HALF, z: 0, w: 2, d: ARENA_HALF * 2 },
    { x: ARENA_HALF, z: 0, w: 2, d: ARENA_HALF * 2 }
  ];

  wallConfigs.forEach(cfg => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(cfg.w, wallHeight, cfg.d), wallMat);
    mesh.position.set(cfg.x, wallHeight / 2, cfg.z);
    mesh.receiveShadow = true;
    scene.add(mesh);
    shootableMeshes.push(mesh);

    // Neon trim strip along wall
    const strip = new THREE.Mesh(new THREE.BoxGeometry(cfg.w * 0.99, 0.25, cfg.d * 1.05), neonTrimMat);
    strip.position.set(cfg.x, 2.5, cfg.z);
    scene.add(strip);
  });

  // Interior Obstacles, Platforms & Cover Blocks
  const blockMat = new THREE.MeshStandardMaterial({
    color: 0x18243c,
    roughness: 0.35,
    metalness: 0.45
  });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x00f0ff, transparent: true, opacity: 0.5 });

  function addBlock(x, z, w, h, d, neonColor = 0x00f0ff) {
    const geo = new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, blockMat);
    mesh.position.set(x, h / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    shootableMeshes.push(mesh);

    const edges = new THREE.EdgesGeometry(geo);
    const line = new THREE.LineSegments(edges, neonColor === 0x00f0ff ? edgeMat : new THREE.LineBasicMaterial({ color: neonColor, transparent: true, opacity: 0.6 }));
    mesh.add(line);

    obstacles.push({
      minX: x - w / 2,
      maxX: x + w / 2,
      minZ: z - d / 2,
      maxZ: z + d / 2,
      maxY: h,
      mesh
    });
  }

  // Central Cyber Tower / Platform (can jump onto it via jump pads!)
  addBlock(0, 0, 12, 3.2, 12, 0x00f0ff);
  addBlock(0, 0, 3.5, 9, 3.5, 0xff0055);

  // 4 Symmetric Pillars / Sniper Perches
  const pillarCoords = [
    [-22, -22], [22, -22], [-22, 22], [22, 22]
  ];
  pillarCoords.forEach(([px, pz]) => {
    addBlock(px, pz, 7, 4.0, 7, 0x00f0ff);
  });

  // Cover walls & tactical barriers
  addBlock(0, -26, 14, 3.0, 2.5, 0xff0055);
  addBlock(0, 26, 14, 3.0, 2.5, 0xff0055);
  addBlock(-26, 0, 2.5, 3.0, 14, 0xff0055);
  addBlock(26, 0, 2.5, 3.0, 14, 0xff0055);

  // Outer corner bunkers
  addBlock(-38, -14, 4, 4.5, 8);
  addBlock(38, -14, 4, 4.5, 8);
  addBlock(-38, 14, 4, 4.5, 8);
  addBlock(38, 14, 4, 4.5, 8);
  addBlock(-14, -38, 8, 4.5, 4);
  addBlock(14, -38, 8, 4.5, 4);
  addBlock(-14, 38, 8, 4.5, 4);
  addBlock(14, 38, 8, 4.5, 4);

  // Jump Pads (Launch player high into the air!)
  const padCoords = [
    [-12, 0], [12, 0], [0, -12], [0, 12],
    [-34, -34], [34, -34], [-34, 34], [34, 34]
  ];
  const padGeo = new THREE.CylinderGeometry(1.8, 2.1, 0.3, 24);
  const padMat = new THREE.MeshBasicMaterial({ color: 0x00ff88 });
  const padRingGeo = new THREE.RingGeometry(1.9, 2.4, 24);
  const padRingMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff, side: THREE.DoubleSide });

  padCoords.forEach(([jx, jz]) => {
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(jx, 0.15, jz);
    scene.add(pad);

    const ring = new THREE.Mesh(padRingGeo, padRingMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(jx, 0.05, jz);
    scene.add(ring);

    jumpPads.push({ x: jx, z: jz, radius: 2.1, ring });
  });

  // Distant decorative cyber towers outside arena
  const bgTowerMat = new THREE.MeshBasicMaterial({ color: 0x091022, wireframe: true });
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const dist = 90 + (i % 3) * 20;
    const h = 35 + (i % 4) * 18;
    const tMesh = new THREE.Mesh(new THREE.BoxGeometry(12, h, 12), bgTowerMat);
    tMesh.position.set(Math.cos(angle) * dist, h / 2 - 5, Math.sin(angle) * dist);
    scene.add(tMesh);
  }
}

buildArena();

// ==================== FIRST-PERSON 3D WEAPON VIEWMODEL ====================
const weaponGroup = new THREE.Group();
camera.add(weaponGroup);

const weaponMeshes = [];
let muzzleFlashMesh = null;
let muzzleLight = null;

// Box limb stretched between two points (used for first-person arms)
function addLimb(parent, from, to, thick, mat) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const m = new THREE.Mesh(new THREE.BoxGeometry(thick, thick * 0.9, len), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
  parent.add(m);
  return m;
}

const ANDROID_ARMOR_COLOR = 0xe4e8f2;
const ANDROID_JOINT_COLOR = 0x181a24;
const VM_HAND_MAT = new THREE.MeshStandardMaterial({ color: ANDROID_JOINT_COLOR, roughness: 0.7, metalness: 0.3 });
const VM_ARMOR_MAT = new THREE.MeshStandardMaterial({ color: ANDROID_ARMOR_COLOR, roughness: 0.45, metalness: 0.4 });
const VM_ANDROID_LIGHT_MAT = new THREE.MeshBasicMaterial({ color: ANDROID_LIGHT_COLOR });

function addArm(parent, hand, elbowOffset, isLeft) {
  const h = hand;
  const before = parent.children.length;
  // Glove + knuckle plate
  const glove = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.085, 0.09), VM_HAND_MAT);
  glove.position.set(h[0] + (isLeft ? -0.012 : 0.012), h[1], h[2]);
  parent.add(glove);
  const knuckle = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.02, 0.05), VM_ANDROID_LIGHT_MAT);
  knuckle.position.set(glove.position.x + (isLeft ? -0.03 : 0.03), h[1] + 0.025, h[2] - 0.01);
  parent.add(knuckle);
  // Forearm toward the elbow (off-screen), with a glowing cuff band
  const wrist = [glove.position.x, h[1] - 0.02, h[2] + 0.04];
  const elbow = [h[0] + elbowOffset[0], h[1] + elbowOffset[1], h[2] + elbowOffset[2]];
  addLimb(parent, wrist, elbow, 0.085, VM_ARMOR_MAT);
  const cuff = addLimb(parent, wrist, [
    wrist[0] + (elbow[0] - wrist[0]) * 0.12,
    wrist[1] + (elbow[1] - wrist[1]) * 0.12,
    wrist[2] + (elbow[2] - wrist[2]) * 0.12
  ], 0.092, VM_ANDROID_LIGHT_MAT);
  cuff.scale.z = 0.6;
  for (let i = before; i < parent.children.length; i++) parent.children[i].userData.isArm = true;
}

function drawGunAmmo(grp, ammo, max) {
  const c = grp.userData.ammoCanvas;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.fillStyle = 'rgba(2, 8, 16, 0.85)';
  ctx.fillRect(0, 0, c.width, c.height);
  const low = ammo <= Math.ceil(max * 0.25);
  ctx.fillStyle = low ? '#ff3355' : grp.userData.cssColor;
  ctx.font = 'bold 34px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(ammo).padStart(2, '0'), c.width / 2, c.height / 2 + 2);
  ctx.strokeStyle = grp.userData.cssColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, c.width - 2, c.height - 2);
  grp.userData.ammoTex.needsUpdate = true;
}

// Viewmodel animation state (sway, switch, reload, fire glow)
const vmState = { swayX: 0, swayY: 0, prevYaw: 0, prevPitch: 0, switchT: 0, kick: 0, glow: 0 };

function buildViewModels() {
  const darkMetalBase = new THREE.MeshStandardMaterial({ color: 0x18202c, roughness: 0.32, metalness: 0.82 });
  const gunMetalBase = new THREE.MeshStandardMaterial({ color: 0x2c374b, roughness: 0.25, metalness: 0.88 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x0e1218, roughness: 0.75, metalness: 0.2 });

  BASE_WEAPONS.forEach((w, idx) => {
    const grp = new THREE.Group();
    const darkMetal = darkMetalBase.clone();
    const gunMetal = gunMetalBase.clone();
    const accentMat = new THREE.MeshBasicMaterial({ color: w.color });
    const glassMat = new THREE.MeshBasicMaterial({ color: w.color, transparent: true, opacity: 0.38, side: THREE.DoubleSide });
    grp.userData.darkMat = darkMetal;
    grp.userData.gunMat = gunMetal;
    grp.userData.glassMat = glassMat;

    if (w.id === 'AR') {
      // Upper & Lower Receiver
      const upper = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.085, 0.46), gunMetal);
      upper.position.set(0, 0.03, -0.08);
      const lower = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.065, 0.34), darkMetal);
      lower.position.set(0, -0.03, -0.04);

      // Handguard & Barrel Shroud
      const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.082, 0.34), darkMetal);
      shroud.position.set(0, 0.025, -0.42);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.32, 14), gunMetal);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.025, -0.62);
      const muzzleBrake = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.022, 0.08, 12), darkMetal);
      muzzleBrake.rotation.x = Math.PI / 2;
      muzzleBrake.position.set(0, 0.025, -0.78);

      // Pistol Grip, Angled Magazine & Tactical Stock
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.075), gripMat);
      grip.rotation.x = 0.28;
      grip.position.set(0, -0.11, 0.06);

      const mag = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.19, 0.085), darkMetal);
      mag.rotation.x = -0.22;
      mag.position.set(0, -0.13, -0.16);
      const magGlow = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.14, 0.02), accentMat);
      magGlow.rotation.x = -0.22;
      magGlow.position.set(0, -0.13, -0.16);

      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.11, 0.22), gripMat);
      stock.position.set(0, 0.01, 0.22);

      // Top Rail & Holographic Sight
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.018, 0.52), darkMetal);
      rail.position.set(0, 0.078, -0.16);
      const holoFrame = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.065, 0.09), gunMetal);
      holoFrame.position.set(0, 0.115, -0.05);
      const holoLens = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.045), glassMat);
      holoLens.position.set(0, 0.118, -0.05);

      // Neon Energy Strips & Side Vents
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.018, 0.54), accentMat);
      strip.position.set(0, 0.032, -0.22);

      grp.add(upper, lower, shroud, barrel, muzzleBrake, grip, mag, magGlow, stock, rail, holoFrame, holoLens, strip);
    } else if (w.id === 'shotgun') {
      // Heavy Receiver & Stock
      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.13, 0.44), gunMetal);
      receiver.position.set(0, 0.02, -0.04);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.14, 0.08), gripMat);
      grip.rotation.x = 0.32;
      grip.position.set(0, -0.10, 0.12);
      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.22), darkMetal);
      stock.position.set(0, 0.0, 0.26);

      // Twin Heavy Barrels (Main + Underbarrel Mag Tube)
      const topBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.62, 16), darkMetal);
      topBarrel.rotation.x = Math.PI / 2;
      topBarrel.position.set(0, 0.05, -0.52);
      const underTube = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.56, 16), gunMetal);
      underTube.rotation.x = Math.PI / 2;
      underTube.position.set(0, -0.01, -0.49);

      // Ribbed Pump Forend & Heat Shield
      const pump = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.28, 12), gripMat);
      pump.rotation.x = Math.PI / 2;
      pump.position.set(0, -0.01, -0.42);
      const pumpGlow = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.24), accentMat);
      pumpGlow.position.set(0, -0.01, -0.42);

      // Side Shell Holders (Glowing Orange Slug Shells)
      for (let s = 0; s < 4; s++) {
        const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.055, 8), accentMat);
        shell.position.set(0.068, 0.025, -0.14 + s * 0.06);
        grp.add(shell);
      }

      // Rear & Front Iron Sights
      const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.035, 0.02), accentMat);
      frontSight.position.set(0, 0.095, -0.78);

      grp.add(receiver, grip, stock, topBarrel, underTube, pump, pumpGlow, frontSight);
    } else if (w.id === 'sniper') {
      // Precision Chassis & Cheek-rest Stock
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.56), gunMetal);
      chassis.position.set(0, 0.015, -0.08);
      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.12, 0.28), darkMetal);
      stock.position.set(0, 0.01, 0.28);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.14, 0.07), gripMat);
      grip.rotation.x = 0.25;
      grip.position.set(0, -0.11, 0.08);
      const mag = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.14, 0.12), darkMetal);
      mag.position.set(0, -0.10, -0.12);

      // Long Fluted Bull Barrel & Muzzle Brake
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.026, 0.85, 16), darkMetal);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.03, -0.68);
      const brake = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.05, 0.11), gunMetal);
      brake.position.set(0, 0.03, -1.10);

      // High-Magnification Scope with Mount Rings & Glowing Lenses
      const mount1 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 0.03), darkMetal);
      mount1.position.set(0, 0.09, -0.02);
      const mount2 = mount1.clone();
      mount2.position.set(0, 0.09, -0.22);

      const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.38, 16), gunMetal);
      scopeTube.rotation.x = Math.PI / 2;
      scopeTube.position.set(0, 0.125, -0.12);
      const scopeBellFront = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.032, 0.09, 16), darkMetal);
      scopeBellFront.rotation.x = Math.PI / 2;
      scopeBellFront.position.set(0, 0.125, -0.33);
      const scopeLens = new THREE.Mesh(new THREE.CircleGeometry(0.038, 16), glassMat);
      scopeLens.position.set(0, 0.125, 0.071);

      // Railgun Energy Capacitors along Barrel
      const coreStrip = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.024, 0.68), accentMat);
      coreStrip.position.set(0, 0.03, -0.24);

      grp.add(chassis, stock, grip, mag, barrel, brake, mount1, mount2, scopeTube, scopeBellFront, scopeLens, coreStrip);
    } else if (w.id === 'launcher') {
      // Heavy Cylindrical Launch Tube & Flared Vent
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.078, 0.82, 20), gunMetal);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(0, 0.035, -0.24);

      const frontCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.088, 0.12, 20), darkMetal);
      frontCollar.rotation.x = Math.PI / 2;
      frontCollar.position.set(0, 0.035, -0.64);

      const rearCone = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.075, 0.14, 20), darkMetal);
      rearCone.rotation.x = Math.PI / 2;
      rearCone.position.set(0, 0.035, 0.21);

      // Glowing Plasma Energy Canister Underneath
      const canister = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.32, 14), accentMat);
      canister.rotation.x = Math.PI / 2;
      canister.position.set(0, -0.065, -0.28);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.15, 0.08), gripMat);
      grip.rotation.x = 0.22;
      grip.position.set(0, -0.11, -0.02);

      // Glowing Cooling Rings & Side Targeting Module
      for (let r = 0; r < 3; r++) {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.035, 20), accentMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(0, 0.035, -0.50 + r * 0.16);
        grp.add(ring);
      }

      const sideSight = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.14), darkMetal);
      sideSight.position.set(-0.095, 0.06, -0.22);
      const sideLens = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.04), glassMat);
      sideLens.position.set(-0.095, 0.06, -0.148);

      grp.add(tube, frontCollar, rearCone, canister, grip, sideSight, sideLens);
    }

    // First-person arms: right hand on the grip, left hand on the fore-end
    const HAND_POSE = {
      AR: { grip: [0, -0.11, 0.06], fore: [0, -0.035, -0.40] },
      shotgun: { grip: [0, -0.10, 0.12], fore: [0, -0.05, -0.42] },
      sniper: { grip: [0, -0.11, 0.08], fore: [0, -0.02, -0.42] },
      launcher: { grip: [0, -0.12, -0.02], fore: [0, -0.06, -0.36] }
    }[w.id];
    addArm(grp, HAND_POSE.grip, [0.07, -0.32, 0.55], false);
    addArm(grp, HAND_POSE.fore, [-0.32, -0.36, 0.28], true);

    // Small glowing ammo readout on the left side of the receiver
    const AMMO_PANEL = {
      AR: [-0.0485, 0.03, -0.02],
      shotgun: [-0.0635, 0.02, 0.0],
      sniper: [-0.0465, 0.015, -0.02],
      launcher: [-0.082, 0.035, 0.06]
    }[w.id];
    const ammoCanvas = document.createElement('canvas');
    ammoCanvas.width = 96;
    ammoCanvas.height = 48;
    const ammoTex = new THREE.CanvasTexture(ammoCanvas);
    const ammoPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.075, 0.0375),
      new THREE.MeshBasicMaterial({ map: ammoTex, transparent: true })
    );
    ammoPanel.position.set(AMMO_PANEL[0], AMMO_PANEL[1], AMMO_PANEL[2]);
    ammoPanel.rotation.y = -Math.PI / 2;
    grp.add(ammoPanel);

    grp.userData.accentMat = accentMat;
    grp.userData.accentBase = new THREE.Color(w.color);
    grp.userData.ammoCanvas = ammoCanvas;
    grp.userData.ammoTex = ammoTex;
    grp.userData.lastAmmo = -1;
    grp.userData.cssColor = '#' + new THREE.Color(w.color).getHexString();

    grp.visible = idx === 0;
    weaponGroup.add(grp);
    weaponMeshes.push(grp);
  });

  const knife = new THREE.Group();
  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(-0.035, 0);
  bladeShape.lineTo(-0.043, 0.22);
  bladeShape.lineTo(0.012, 0.35);
  bladeShape.lineTo(0.043, 0.25);
  bladeShape.lineTo(0.038, 0);
  bladeShape.closePath();
  const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.012, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1
  }), VM_ARMOR_MAT);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.024, 0.04), VM_ANDROID_LIGHT_MAT);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, 0.042), gripMat);
  grip.position.y = -0.08;
  knife.add(blade, guard, grip);
  addArm(knife, [0, -0.08, 0], [0.07, -0.32, 0.55], false);
  knife.visible = false;
  weaponGroup.add(knife);
  weaponMeshes.push(knife);

  // Multi-layered Starburst Muzzle Flash
  muzzleFlashMesh = new THREE.Group();
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffffbb, transparent: true, opacity: 0.92 });
  const cone1 = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.36, 8), flashMat);
  cone1.rotation.x = Math.PI / 2;
  const cone2 = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.2, 6), flashMat);
  cone2.rotation.x = Math.PI / 2;
  cone2.rotation.z = Math.PI / 6;
  muzzleFlashMesh.add(cone1, cone2);
  muzzleFlashMesh.position.set(0, 0.03, -0.92);
  muzzleFlashMesh.visible = false;
  weaponGroup.add(muzzleFlashMesh);

  muzzleLight = new THREE.PointLight(0x00f0ff, 0, 10);
  muzzleLight.position.set(0, 0.1, -0.8);
  weaponGroup.add(muzzleLight);

  weaponGroup.position.set(0.28, -0.24, -0.45);
}

buildViewModels();

// ==================== ENEMIES, PROJECTILES & PARTICLES ====================
const enemies = [];
const enemyProjectiles = [];
const playerRockets = [];
const particles = [];
const tracers = [];
const grenades = [];
const shockwaves = [];
const meteorStrikes = [];
let nextEnemyId = 1;

// Free GPU buffers of a removed object (skipping shared geometries/materials)
function disposeObject3D(root) {
  root.traverse(obj => {
    if (obj.geometry && (!obj.geometry.userData || !obj.geometry.userData.shared)) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach(m => {
          if (!m.userData || !m.userData.shared) m.dispose();
        });
      } else if (!obj.material.userData || !obj.material.userData.shared) {
        obj.material.dispose();
      }
    }
  });
}

function removeAndDispose(obj) {
  scene.remove(obj);
  disposeObject3D(obj);
}

function markShared(resource) {
  resource.userData = resource.userData || {};
  resource.userData.shared = true;
  return resource;
}

// Shared geometries & materials for frequently spawned objects (particles, projectiles, pickups, grenades, shockwaves)
const PARTICLE_GEO = markShared(new THREE.BoxGeometry(0.14, 0.14, 0.14));
const ENEMY_PROJ_GEO = markShared(new THREE.SphereGeometry(0.28, 8, 8));
const GRENADE_GEO = markShared(new THREE.SphereGeometry(0.24, 12, 12));
const GRENADE_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0xffaa00 }));
const SHOCKWAVE_GEO = markShared(new THREE.RingGeometry(0.4, 1.0, 32));
const PICKUP_BOX_GEO = markShared(new THREE.OctahedronGeometry(0.55, 0));
const PICKUP_RING_GEO = markShared(new THREE.OctahedronGeometry(0.75, 0));
const PICKUP_BOX_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0x00ff88, wireframe: false }));
const PICKUP_RING_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true }));
// Plasma grenade model parts (shared)
const GRENADE_BODY_GEO = markShared(new THREE.SphereGeometry(0.2, 16, 12));
const GRENADE_BAND_GEO = markShared(new THREE.TorusGeometry(0.205, 0.028, 8, 24));
const GRENADE_CAP_GEO = markShared(new THREE.CylinderGeometry(0.065, 0.085, 0.09, 12));
const GRENADE_LEVER_GEO = markShared(new THREE.BoxGeometry(0.04, 0.03, 0.22));
const GRENADE_LIGHT_GEO = markShared(new THREE.SphereGeometry(0.045, 10, 8));
const GRENADE_HALO_GEO = markShared(new THREE.SphereGeometry(0.42, 14, 10));
const GRENADE_BODY_MAT = markShared(new THREE.MeshStandardMaterial({ color: 0x2a3140, roughness: 0.35, metalness: 0.85 }));
const GRENADE_BAND_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0xffaa00 }));
const EXPLOSION_FLASH_GEO = markShared(new THREE.SphereGeometry(1, 18, 12));

function createGrenadeMesh() {
  const grp = new THREE.Group();
  const body = new THREE.Mesh(GRENADE_BODY_GEO, GRENADE_BODY_MAT);
  body.scale.set(1, 1.18, 1);
  grp.add(body);
  [-0.07, 0.07].forEach(y => {
    const band = new THREE.Mesh(GRENADE_BAND_GEO, GRENADE_BAND_MAT);
    band.rotation.x = Math.PI / 2;
    band.position.y = y;
    grp.add(band);
  });
  const cap = new THREE.Mesh(GRENADE_CAP_GEO, GRENADE_BODY_MAT);
  cap.position.y = 0.25;
  grp.add(cap);
  const lever = new THREE.Mesh(GRENADE_LEVER_GEO, GRENADE_BODY_MAT);
  lever.position.set(0.07, 0.2, 0);
  lever.rotation.x = 0.35;
  grp.add(lever);
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xffdd55 });
  const light = new THREE.Mesh(GRENADE_LIGHT_GEO, lightMat);
  light.position.y = 0.31;
  grp.add(light);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffaa00, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const halo = new THREE.Mesh(GRENADE_HALO_GEO, haloMat);
  grp.add(halo);
  return { grp, lightMat, haloMat, halo };
}

const ROCKET_CORE_GEO = markShared(new THREE.CylinderGeometry(0.11, 0.14, 0.72, 10));
ROCKET_CORE_GEO.rotateX(Math.PI / 2);
const ROCKET_NOSE_GEO = markShared(new THREE.ConeGeometry(0.11, 0.24, 10));
ROCKET_NOSE_GEO.rotateX(Math.PI / 2);
const ROCKET_GLOW_GEO = markShared(new THREE.SphereGeometry(0.24, 10, 10));
const ROCKET_BODY_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0xe6fff5 }));
const ROCKET_GLOW_MAT = markShared(new THREE.MeshBasicMaterial({ color: 0x00ff88, transparent: true, opacity: 0.72 }));

const MAX_PARTICLES = 240;
const particlePool = [];

function releaseParticle(pt) {
  scene.remove(pt.mesh);
  particlePool.push(pt);
}

const particleMatCache = new Map();
function getParticleMaterial(color) {
  let mat = particleMatCache.get(color);
  if (!mat) {
    mat = markShared(new THREE.MeshBasicMaterial({ color }));
    particleMatCache.set(color, mat);
  }
  return mat;
}

// Raid tuning
const RAID_ENRAGE_TIME = 240; // seconds after the raid boss appears
const RAID_SLAM_RADIUS = 9.5;
const RAID_SHIELD_RECHARGE = 45; // Phase 3: seconds after the shield breaks before it comes back

const ENEMY_TYPES = {
  grunt: {
    name: 'STALKER BOT',
    hp: 65,
    speed: 9.0,
    damage: 12,
    score: 100,
    credits: 25,
    color: 0xff3344,
    scale: 1.0,
    ranged: false
  },
  runner: {
    name: 'BLITZ DRONE',
    hp: 40,
    speed: 14.5,
    damage: 9,
    score: 130,
    credits: 30,
    color: 0xff0055,
    scale: 0.88,
    ranged: false
  },
  shooter: {
    name: 'PLASMA GUNNER',
    hp: 90,
    speed: 6.5,
    damage: 14,
    score: 180,
    credits: 42,
    color: 0xaa00ff,
    scale: 1.05,
    ranged: true
  },
  tank: {
    name: 'GOLIATH MECH',
    hp: 260,
    speed: 5.2,
    damage: 25,
    score: 350,
    credits: 85,
    color: 0xff6600,
    scale: 1.5,
    ranged: true
  },
  boss: {
    name: 'OMEGA TITAN',
    hp: 1100,
    speed: 4.8,
    damage: 32,
    score: 1500,
    credits: 350,
    color: 0xff0055,
    scale: 2.3,
    ranged: true,
    isBoss: true
  },
  raidBoss: {
    name: 'APEX OVERLORD',
    hp: 7000,
    speed: 6.0,
    damage: 42,
    score: 10000,
    credits: 2000,
    color: 0xffaa00,
    scale: 3.1,
    ranged: true,
    isBoss: true,
    isRaidBoss: true
  },
  // Stationary generator that keeps the raid boss's energy shield up
  shieldNode: {
    name: 'SHIELD PYLON',
    hp: 380,
    speed: 0,
    damage: 0,
    score: 400,
    credits: 120,
    color: 0x33aaff,
    scale: 1.0,
    ranged: false,
    isShieldNode: true
  }
};

// Shared emissive map for enemy skins: white circuit traces on black, tinted per enemy by
// the material's emissive color. Its offset scrolls each frame so data appears to flow upward.
function createCircuitTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);

  // Deterministic pseudo-random so the pattern is the same every load
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  // Faint grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= size; i += 32) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke();
  }

  // Traces: right-angle walks on a 16px grid, ending in round pads
  const step = 16;
  for (let t = 0; t < 22; t++) {
    let x = Math.floor(rand() * 16) * step;
    let y = Math.floor(rand() * 16) * step;
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.55 + rand() * 0.45})`;
    ctx.lineWidth = rand() < 0.3 ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const segs = 2 + Math.floor(rand() * 4);
    for (let k = 0; k < segs; k++) {
      const len = (1 + Math.floor(rand() * 4)) * step;
      if (rand() < 0.5) x += rand() < 0.5 ? len : -len;
      else y += rand() < 0.5 ? len : -len;
      x = Math.max(0, Math.min(size, x));
      y = Math.max(0, Math.min(size, y));
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // A few chip blocks
  for (let c = 0; c < 4; c++) {
    const cx = Math.floor(rand() * 12) * step + 8;
    const cy = Math.floor(rand() * 12) * step + 8;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 2;
    ctx.strokeRect(cx, cy, 40, 28);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.fillRect(cx + 6, cy + 6, 28, 16);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

const ENEMY_CIRCUIT_TEX = createCircuitTexture();

function spawnEnemy(forceType = null, isElite = false, opts = null) {
  let typeKey = forceType;
  if (!typeKey) {
    const r = Math.random();
    typeKey = 'grunt';
    if (game.wave >= 4 && r < 0.16) {
      typeKey = 'tank';
    } else if (game.wave >= 3 && r < 0.42) {
      typeKey = 'shooter';
    } else if (game.wave >= 2 && r < 0.68) {
      typeKey = 'runner';
    }
  }

  const cfg = ENEMY_TYPES[typeKey];
  const waveHpScale = cfg.isRaidBoss ? 1 : (1 + (game.wave - 1) * 0.16);
  const mpHpMult = (typeof mp !== 'undefined' && mp.active && mp.isCoop() && mp.isHost && !opts?.maxHp)
    ? mp.getCoopHpScale(!!cfg.isRaidBoss)
    : 1;
  const maxHp = opts?.maxHp || Math.round(cfg.hp * waveHpScale * (isElite ? ELITE.hpMult : 1) * mpHpMult);
  const bodyColor = isElite ? ELITE.color : cfg.color;

  // Pick spawn point near arena perimeter away from player (or use synced position)
  let sx = 0, sz = 0, bestDist = -1;
  if (opts && Number.isFinite(opts.x) && Number.isFinite(opts.z)) {
    sx = opts.x;
    sz = opts.z;
  } else if (cfg.isRaidBoss) {
    sx = 0;
    sz = -34;
  } else {
    for (let attempt = 0; attempt < 10; attempt++) {
      const side = Math.floor(Math.random() * 4);
      const offset = (Math.random() * 2 - 1) * (ARENA_HALF - 6);
      let cx, cz;
      if (side === 0) { cx = offset; cz = -(ARENA_HALF - 5); }
      else if (side === 1) { cx = offset; cz = (ARENA_HALF - 5); }
      else if (side === 2) { cx = -(ARENA_HALF - 5); cz = offset; }
      else { cx = (ARENA_HALF - 5); cz = offset; }

      const d = Math.hypot(cx - game.player.pos.x, cz - game.player.pos.z);
      if (d > bestDist) {
        bestDist = d;
        sx = cx;
        sz = cz;
      }
      if (d > 22) break;
    }
  }

  const group = new THREE.Group();
  const s = cfg.scale * (isElite ? 1.15 : 1);
  const hitMeshes = [];

  const baseGlow = isElite ? 1.6 : 1.1;
  const isCircuitBlock = !cfg.isBoss && !cfg.isShieldNode;
  const shellMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(bodyColor).lerp(new THREE.Color(0x05070f), isCircuitBlock ? 0.52 : 0.85),
    emissive: new THREE.Color(bodyColor).multiplyScalar(isCircuitBlock ? 0.9 : 0.6),
    emissiveMap: isCircuitBlock ? ENEMY_CIRCUIT_TEX : null,
    emissiveIntensity: baseGlow * 0.9,
    transparent: isCircuitBlock,
    opacity: isCircuitBlock ? 0.8 : 1,
    depthWrite: !isCircuitBlock,
    roughness: 0.35,
    metalness: 0.65
  });
  // Distinct critical head material: lighter metallic core + brighter crit-tinted glow so the headshot zone reads at a glance
  const critTint = new THREE.Color(bodyColor).lerp(new THREE.Color(0xfff0b0), 0.45);
  const headMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(bodyColor).lerp(new THREE.Color(0x1b2436), 0.55),
    emissive: critTint,
    emissiveMap: ENEMY_CIRCUIT_TEX,
    emissiveIntensity: baseGlow * 1.45,
    roughness: 0.22,
    metalness: 0.75
  });
  const visorMat = new THREE.MeshBasicMaterial({ color: 0x050a14, transparent: true, opacity: 0.88 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: isElite || cfg.isBoss ? 0xffbb22 : 0xff2233 });

  // Dark visor band + two glowing eyes drawn on the front (+z) face. Decorative only (no raycast).
  function addEyes(parent, centerY, faceW, faceH, faceZ, withVisor = true) {
    if (withVisor) {
      const visor = new THREE.Mesh(new THREE.BoxGeometry(faceW * 0.82, faceH * 0.34, 0.04), visorMat);
      visor.position.set(0, centerY, faceZ + 0.015);
      visor.raycast = () => {};
      parent.add(visor);
    }
    [-1, 1].forEach(side => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(faceW * 0.115, 16, 12), eyeMat);
      eye.position.set(side * faceW * 0.23, centerY, faceZ + 0.032);
      eye.scale.set(0.85, 1.25, 0.28);
      eye.raycast = () => {};
      parent.add(eye);
    });
  }

  // Squash/hop animation moves this inner group; the outer group keeps position + facing
  const bodyGroup = new THREE.Group();
  group.add(bodyGroup);

  function addPart(geo, mat, x, y, z, isHead = false) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    bodyGroup.add(m);
    hitMeshes.push({ mesh: m, isHead });
    return m;
  }

  // Separate invisible body and critical hit volumes.
  const hitBoxMat = new THREE.MeshBasicMaterial({ visible: false });

  function addStandardHitVolumes(w, h, d, baseY, headFrac) {
    const headH = h * headFrac;
    const bodyH = h - headH;

    const bodyHit = addPart(new THREE.BoxGeometry(w, bodyH, d), hitBoxMat, 0, baseY + bodyH / 2, 0, false);
    const headHit = addPart(new THREE.BoxGeometry(w, headH, d), hitBoxMat, 0, baseY + bodyH + headH / 2, 0, true);
    bodyHit.castShadow = false;
    headHit.castShadow = false;
  }

  // Giant mech for bosses: legs, torso, shoulder armor, arm cannons and a visor head.
  // Visible parts don't raycast; two invisible volumes decide body vs. head hits.
  const accentMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(bodyColor).lerp(new THREE.Color(0xffffff), cfg.isRaidBoss ? 0.35 : 0.25)
  });
  const jointMat = new THREE.MeshStandardMaterial({ color: 0x1a2130, roughness: 0.5, metalness: 0.8 });

  function addVisual(parent, geo, mat, x, y, z) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.raycast = () => {};
    parent.add(m);
    return m;
  }

  function addCircuitBlock(w, h, d, baseY, headFrac) {
    const shell = addVisual(bodyGroup, new THREE.BoxGeometry(w, h, d), shellMat, 0, baseY + h / 2, 0);
    shell.castShadow = false;

    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(shell.geometry),
      new THREE.LineBasicMaterial({ color: bodyColor, transparent: true, opacity: 0.52, depthWrite: false })
    );
    outline.position.copy(shell.position);
    outline.raycast = () => {};
    bodyGroup.add(outline);

    const blackEyeMat = new THREE.MeshBasicMaterial({ color: 0x030407 });
    const eyeY = baseY + h * (1 - headFrac * 0.56);
    for (const side of [-1, 1]) {
      addVisual(bodyGroup, new THREE.BoxGeometry(w * 0.19, h * 0.105, d * 0.035),
        blackEyeMat, side * w * 0.20, eyeY, d * 0.518);
    }
    addStandardHitVolumes(w, h, d, baseY, headFrac);
  }

  function addRobot(W, H, D) {
    const legH = 0.36 * H;
    const legW = 0.3 * W;
    const legD = 0.55 * D;
    const legX = 0.28 * W;
    const legs = [];
    [-1, 1].forEach(side => {
      const hip = new THREE.Group();
      hip.position.set(side * legX, legH, 0);
      bodyGroup.add(hip);
      addVisual(hip, new THREE.BoxGeometry(legW, legH * 0.94, legD), shellMat, 0, -legH * 0.47, 0);
      addVisual(hip, new THREE.BoxGeometry(legW * 1.04, legH * 0.12, legD * 1.08), jointMat, 0, -legH * 0.5, 0);
      addVisual(hip, new THREE.BoxGeometry(legW * 1.2, 0.06 * H, legD * 1.5), jointMat, 0, -legH + 0.03 * H, legD * 0.2);
      addVisual(hip, new THREE.BoxGeometry(legW * 0.5, legH * 0.05, 0.04), accentMat, 0, -legH * 0.5, legD * 0.56);
      legs.push(hip);
    });

    // Pelvis + torso with glowing chest core and vents
    addVisual(bodyGroup, new THREE.BoxGeometry(0.72 * W, 0.08 * H, 0.6 * D), jointMat, 0, legH + 0.04 * H, 0);
    const torsoY = 0.59 * H;
    addVisual(bodyGroup, new THREE.BoxGeometry(W, 0.3 * H, D), shellMat, 0, torsoY, 0);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.36 * W, 0.1 * H, 0.05), accentMat, 0, 0.63 * H, D / 2 + 0.02);
    [-1, 1].forEach(side => {
      addVisual(bodyGroup, new THREE.BoxGeometry(0.22 * W, 0.02 * H, 0.04), accentMat, side * 0.27 * W, 0.51 * H, D / 2 + 0.02);
    });

    // Shoulders + arms ending in cannons (pivot at the shoulder for swinging)
    const shoulderX = W / 2 + 0.17 * W;
    const arms = [];
    [-1, 1].forEach(side => {
      addVisual(bodyGroup, new THREE.BoxGeometry(0.36 * W, 0.12 * H, 0.8 * D), shellMat, side * shoulderX, 0.71 * H, 0);
      addVisual(bodyGroup, new THREE.BoxGeometry(0.37 * W, 0.015 * H, 0.81 * D), accentMat, side * shoulderX, 0.77 * H, 0);
      const shoulder = new THREE.Group();
      shoulder.position.set(side * shoulderX, 0.66 * H, 0);
      bodyGroup.add(shoulder);
      addVisual(shoulder, new THREE.BoxGeometry(0.24 * W, 0.28 * H, 0.34 * D), jointMat, 0, -0.14 * H, 0);
      addVisual(shoulder, new THREE.BoxGeometry(0.3 * W, 0.12 * H, 0.75 * D), shellMat, 0, -0.3 * H, 0.12 * D);
      addVisual(shoulder, new THREE.BoxGeometry(0.12 * W, 0.12 * W, 0.04), accentMat, 0, -0.3 * H, 0.5 * D + 0.02);
      arms.push(shoulder);
    });

    // Neck + head with visor and antenna
    addVisual(bodyGroup, new THREE.BoxGeometry(0.26 * W, 0.04 * H, 0.32 * D), jointMat, 0, 0.76 * H, 0);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.46 * W, 0.14 * H, 0.6 * D), headMat, 0, 0.85 * H, 0);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.38 * W, 0.05 * H, 0.04), visorMat, 0, 0.86 * H, 0.3 * D + 0.015);
    addEyes(bodyGroup, 0.86 * H, 0.46 * W, 0.14 * H, 0.3 * D + 0.01, false);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.04 * W, 0.1 * H, 0.04 * W), jointMat, 0.17 * W, 0.97 * H, -0.1 * D);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.06 * W, 0.02 * H, 0.06 * W), accentMat, 0.17 * W, 1.02 * H, -0.1 * D);

    // Hit volumes: generous body box covering arms, head box slightly larger than the visible head
    addPart(new THREE.BoxGeometry(W * 1.75, 0.76 * H, D * 1.1), hitBoxMat, 0, 0.38 * H, 0, false);
    addPart(new THREE.BoxGeometry(0.62 * W, 0.26 * H, 0.8 * D), hitBoxMat, 0, 0.89 * H, 0, true);

    return { legs, arms };
  }

  // width, height, depth (before scale); types differ by color and silhouette
  const SHAPES = {
    grunt: { w: 1.0, h: 2.2, d: 0.9 },
    shooter: { w: 0.82, h: 2.45, d: 0.78 },
    tank: { w: 1.45, h: 1.9, d: 1.25 },
    boss: { w: 1.25, h: 2.6, d: 1.0 },
    raidBoss: { w: 1.35, h: 2.8, d: 1.1 }
  };
  const hovers = typeKey === 'runner';

  let enemyHeight;
  let robot = null;
  let pylonCrystal = null;
  if (cfg.isShieldNode) {
    // Pylon: base, pillar, floating crystal (crystal is the weak point)
    addVisual(bodyGroup, new THREE.BoxGeometry(1.6, 0.45, 1.6), jointMat, 0, 0.225, 0);
    addVisual(bodyGroup, new THREE.BoxGeometry(1.7, 0.08, 1.7), accentMat, 0, 0.47, 0);
    addVisual(bodyGroup, new THREE.BoxGeometry(0.55, 2.2, 0.55), shellMat, 0, 1.55, 0);
    [-1, 1].forEach(side => {
      addVisual(bodyGroup, new THREE.BoxGeometry(0.12, 1.6, 0.12), accentMat, side * 0.36, 1.55, 0);
    });
    pylonCrystal = addVisual(
      bodyGroup,
      new THREE.OctahedronGeometry(0.62, 0),
      new THREE.MeshBasicMaterial({ color: 0x88ddff }),
      0, 3.35, 0
    );
    pylonCrystal.scale.set(1, 1.5, 1);
    addPart(new THREE.BoxGeometry(1.6, 2.8, 1.6), hitBoxMat, 0, 1.4, 0, false);
    addPart(new THREE.BoxGeometry(1.3, 1.9, 1.3), hitBoxMat, 0, 3.35, 0, true);
    enemyHeight = 4.3;
  } else if (cfg.isBoss) {
    const shape = SHAPES[typeKey] || SHAPES.boss;
    robot = addRobot(shape.w * s, shape.h * s, shape.d * s);
    enemyHeight = shape.h * s;
  } else if (hovers) {
    const size = 1.0 * s;
    addCircuitBlock(size, size, size, 0.95 * s, 0.5);
    enemyHeight = 1.95 * s;
  } else {
    const shape = SHAPES[typeKey] || SHAPES.grunt;
    addCircuitBlock(shape.w * s, shape.h * s, shape.d * s, 0, 0.4);
    enemyHeight = shape.h * s;
  }

  // Raid Boss energy shield bubble (shown while shield pylons are alive)
  let shieldBubble = null;
  if (cfg.isRaidBoss) {
    shieldBubble = new THREE.Group();
    const r = enemyHeight * 0.62;
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(r, 28, 18),
      new THREE.MeshBasicMaterial({ color: 0x55bbff, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
    );
    const lattice = new THREE.Mesh(
      new THREE.IcosahedronGeometry(r * 1.01, 1),
      new THREE.MeshBasicMaterial({ color: 0x99ddff, wireframe: true, transparent: true, opacity: 0.4, depthWrite: false })
    );
    shell.raycast = () => {};
    lattice.raycast = () => {};
    shieldBubble.add(shell, lattice);
    shieldBubble.userData.lattice = lattice;
    shieldBubble.userData.shellMat = shell.material;
    shieldBubble.position.y = enemyHeight * 0.52;
    shieldBubble.visible = false;
    group.add(shieldBubble);
  }

  // Raid Boss orbital halo ring for unmistakable silhouettes
  let auraRing = null;
  if (cfg.isRaidBoss) {
    auraRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.8, 0.14, 10, 32),
      new THREE.MeshBasicMaterial({ color: 0xffdd44 })
    );
    auraRing.rotation.x = Math.PI / 2;
    auraRing.position.y = enemyHeight * 0.72;
    bodyGroup.add(auraRing);
  }

  // Floating Health Bar above enemy (positioned relative to actual model height)
  const hpBarWidth = 1.36 * s;
  const hpBg = new THREE.Mesh(
    new THREE.PlaneGeometry(1.4 * s, 0.16),
    new THREE.MeshBasicMaterial({ color: 0x220011, side: THREE.DoubleSide })
  );
  hpBg.position.y = enemyHeight + 0.55;
  const hpFg = new THREE.Mesh(
    new THREE.PlaneGeometry(hpBarWidth, 0.12),
    new THREE.MeshBasicMaterial({ color: 0xff3344, side: THREE.DoubleSide })
  );
  hpFg.position.z = 0.01;
  hpBg.add(hpFg);
  group.add(hpBg);

  // Telegraph charge orb for ranged enemies (grows & glows before firing)
  let chargeMesh = null;
  if (cfg.ranged) {
    chargeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 10),
      new THREE.MeshBasicMaterial({ color: cfg.isBoss ? 0xffdd00 : bodyColor, transparent: true, opacity: 0.9 })
    );
    if (robot) {
      const shape = SHAPES[typeKey] || SHAPES.boss;
      chargeMesh.position.set(0, enemyHeight * 0.63, shape.d * s * 0.5 + 0.5);
      chargeMesh.scale.setScalar(1.6);
    } else {
      chargeMesh.position.set(0, 1.6, 0.7 * s);
    }
    chargeMesh.visible = false;
    group.add(chargeMesh);
  }

  group.position.set(sx, opts && Number.isFinite(opts.y) ? opts.y : 0, sz);
  scene.add(group);

  const waveSpeedScale = cfg.isRaidBoss ? 1 : Math.min(1.55, 1 + (game.wave - 1) * 0.03);
  const waveDmgScale = cfg.isRaidBoss ? 1 : Math.min(2.2, 1 + (game.wave - 1) * 0.06);

  const enemyObj = {
    id: (opts && opts.id) || nextEnemyId++,
    typeKey,
    name: isElite ? `ELITE ${cfg.name}` : cfg.name,
    isElite,
    group,
    hitMeshes: hitMeshes.map(h => h.mesh),
    bodyGroup,
    robot,
    isShieldNode: !!cfg.isShieldNode,
    pylonCrystal,
    shieldBubble,
    shielded: false,
    muzzleY: robot ? enemyHeight * 0.63 : 1.6,
    auraRing,
    hovers,
    height: enemyHeight,
    hpBarWidth,
    shellMat,
    headMat,
    baseGlow,
    walkPhase: Math.random() * Math.PI * 2,
    hpBg,
    hpFg,
    chargeMesh,
    hp: opts && Number.isFinite(opts.hp) ? opts.hp : maxHp,
    maxHp,
    speed: cfg.speed * waveSpeedScale * (isElite ? ELITE.speedMult : 1),
    damage: Math.round(cfg.damage * waveDmgScale * (isElite ? ELITE.damageMult : 1)),
    score: cfg.score * (isElite ? ELITE.rewardMult : 1),
    credits: cfg.credits * (isElite ? ELITE.rewardMult : 1),
    color: bodyColor,
    radius: 0.75 * s,
    ranged: cfg.ranged,
    isBoss: !!cfg.isBoss,
    isRaidBoss: !!cfg.isRaidBoss,
    bossPhase: 1,
    novaCooldown: 5.5,
    summonCooldown: 10.0,
    meteorCooldown: 5.0,
    velY: 0,
    baseY: 0,
    jumpCooldown: 0,
    chargeTimer: 0,
    chargeDuration: cfg.isRaidBoss ? 0.55 : (cfg.isBoss ? 0.6 : 0.45),
    attackCooldown: 1.0 + Math.random() * 1.5,
    avoidOb: null,
    avoidCorner: -1,
    strafeDir: Math.random() < 0.5 ? 1 : -1,
    strafeTimer: 1.5
  };

  // Tag every part of the enemy for raycasting (Head vs Body)
  hitMeshes.forEach(({ mesh, isHead }) => {
    mesh.userData = { enemy: enemyObj, isHead };
  });

  enemies.push(enemyObj);
  if (enemyObj.isBoss) {
    updateBossHUD();
  }
  return enemyObj;
}

// ==================== RAID BOSS SHIELD ====================
function isSpotBlocked(x, z, margin) {
  for (const ob of obstacles) {
    if (x > ob.minX - margin && x < ob.maxX + margin && z > ob.minZ - margin && z < ob.maxZ + margin) return true;
  }
  return false;
}

// Host / solo: raise the boss shield by placing pylons on a ring around the arena
function spawnShieldPylons(boss, count) {
  const mpActive = typeof mp !== 'undefined' && mp.active;
  if (mpActive && mp.isGuest()) return;
  const base = Math.random() * Math.PI * 2;
  let placed = 0;
  for (let k = 0; k < count; k++) {
    let spot = null;
    for (const radius of [32, 29, 35, 26]) {
      for (const da of [0, 0.18, -0.18, 0.36, -0.36]) {
        const ang = base + (k / count) * Math.PI * 2 + da;
        const x = Math.cos(ang) * radius;
        const z = Math.sin(ang) * radius;
        if (Math.abs(x) < ARENA_HALF - 4 && Math.abs(z) < ARENA_HALF - 4 && !isSpotBlocked(x, z, 2.2)) {
          spot = { x, z };
          break;
        }
      }
      if (spot) break;
    }
    if (!spot) continue;
    spawnEnemy('shieldNode', false, { x: spot.x, z: spot.z, y: 0 });
    placed++;
  }
  if (placed === 0) return;
  boss.shielded = true;
  const msg = `SHIELD ONLINE // シールドパイロン ${placed}基を全て壊すまでボスは無敵`;
  showAnnouncement(msg);
  if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg);
  updateBossHUD();
}

// Every frame (all clients): shield state (authority only), bubble + pylon tether visuals
function updateRaidShield(dt) {
  const boss = enemies.find(e => e.isRaidBoss);
  const mpActive = typeof mp !== 'undefined' && mp.active;
  const authority = !(mpActive && mp.isGuest());
  const t = performance.now() / 1000;

  if (boss && authority) {
    const nodesAlive = enemies.some(n => n.isShieldNode && n.hp > 0);
    if (boss.shielded && !nodesAlive) {
      boss.shielded = false;
      boss.shieldRecharge = RAID_SHIELD_RECHARGE;
      const msg = 'SHIELD DOWN // 今がチャンス！ボスに攻撃が通る';
      showAnnouncement(msg);
      sfx.playExplosion();
      if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg);
      updateBossHUD();
    }
  }

  if (boss && boss.shieldBubble) {
    const b = boss.shieldBubble;
    if (b.visible !== !!boss.shielded) {
      b.visible = !!boss.shielded;
      updateBossHUD();
    }
    if (b.visible) {
      b.userData.lattice.rotation.y += dt * 0.6;
      b.userData.lattice.rotation.x += dt * 0.25;
      b.userData.shellMat.opacity = 0.13 + 0.06 * Math.sin(t * 4);
      b.scale.setScalar(1 + 0.025 * Math.sin(t * 3));
    }
  }

  for (const n of enemies) {
    if (!n.isShieldNode) continue;
    if (n.pylonCrystal) {
      n.pylonCrystal.rotation.y += dt * 1.8;
      n.pylonCrystal.position.y = 3.35 + Math.sin(t * 2.5 + n.id) * 0.15;
    }
    // Energy tether from the crystal to the boss (local coords; pylons never rotate)
    if (boss) {
      if (!n.tether) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
        n.tether = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.7 }));
        n.tether.frustumCulled = false;
        n.tether.raycast = () => {};
        n.group.add(n.tether);
      }
      const arr = n.tether.geometry.attributes.position.array;
      arr[0] = 0; arr[1] = 3.35; arr[2] = 0;
      arr[3] = boss.group.position.x - n.group.position.x;
      arr[4] = boss.group.position.y + boss.height * 0.55 - n.group.position.y;
      arr[5] = boss.group.position.z - n.group.position.z;
      n.tether.geometry.attributes.position.needsUpdate = true;
      n.tether.material.opacity = 0.45 + 0.3 * Math.sin(t * 8 + n.id);
    }
  }
}

function spawnMeteorStrike(x, z, radius = 6.5, damage = 44, fromRemote = false) {
  const surfaceY = getSurfaceHeightAt(x, z) + 0.08;
  const grp = new THREE.Group();
  const outerMat = new THREE.MeshBasicMaterial({ color: 0xff2244, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const outer = new THREE.Mesh(new THREE.RingGeometry(radius * 0.88, radius, 32), outerMat);
  outer.rotation.x = -Math.PI / 2;
  const fillMat = new THREE.MeshBasicMaterial({ color: 0xff3300, side: THREE.DoubleSide, transparent: true, opacity: 0.28 });
  const fill = new THREE.Mesh(new THREE.CircleGeometry(radius, 32), fillMat);
  fill.rotation.x = -Math.PI / 2;
  fill.scale.setScalar(0.05);
  grp.add(outer, fill);
  grp.position.set(x, surfaceY, z);
  scene.add(grp);

  meteorStrikes.push({ mesh: grp, fill, x, y: surfaceY, z, radius, damage, timer: 1.35, maxTimer: 1.35 });
  if (!fromRemote && typeof mp !== 'undefined' && mp.active && mp.isHost) {
    mp.broadcastMeteorStrike(x, z, radius, damage);
  }
}

function triggerExplosion(centerPos, radius, baseDmg, color = 0xff6600, selfDamageScale = 0, opts = null) {
  sfx.playExplosion();
  spawnHitParticles(centerPos, color, 28);
  spawnHitParticles(centerPos, 0xffdd00, 14);

  // Camera shake proportional to proximity
  const distToPlayer = centerPos.distanceTo(game.player.pos);
  if (distToPlayer < 45) {
    const shake = Math.max(0.08, (1 - distToPlayer / 45) * 0.45);
    game.shakeIntensity = Math.min(0.6, game.shakeIntensity + shake);
  }

  // Self-damage for point-blank explosives (unscaled by dmgMult so upgrades don't one-shot the player)
  if (selfDamageScale > 0 && distToPlayer < radius) {
    const selfFalloff = 1 - (distToPlayer / radius) * 0.55;
    const selfDmg = Math.round(baseDmg * selfDamageScale * selfFalloff);
    if (selfDmg > 0) takePlayerDamage(selfDmg, centerPos, opts && opts.meta ? opts.meta : null);
  }

  // Expanding 3D shockwave ring (shares geometry; ringMat is per-instance for independent opacity fade)
  const ringMat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
  const ringMesh = new THREE.Mesh(SHOCKWAVE_GEO, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.set(centerPos.x, Math.max(0.2, centerPos.y), centerPos.z);
  scene.add(ringMesh);
  shockwaves.push({ mesh: ringMesh, mat: ringMat, maxRadius: radius, life: 0.35, maxLife: 0.35 });

  // Bright fireball flash that swells and fades
  const flashMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35),
    transparent: true, opacity: 0.85 * game.flashStrength, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const flashMesh = new THREE.Mesh(EXPLOSION_FLASH_GEO, flashMat);
  flashMesh.position.copy(centerPos);
  flashMesh.scale.setScalar(0.5);
  scene.add(flashMesh);
  shockwaves.push({ mesh: flashMesh, mat: flashMat, maxRadius: radius, life: 0.28, maxLife: 0.28, flash: true });

  // Notify multiplayer network for local player explosions (PvP splash, Co-op guest splash, visual sync)
  if (!(opts && opts.fromRemote) && typeof mp !== 'undefined' && mp.active) {
    mp.onLocalExplosion(centerPos, radius, baseDmg, color);
  }

  // Do not score post-mortem enemy kills or trigger wave clear if self-damage already ended the run
  if (game.gameOver) return;

  // Boss attacks (meteors, ground slam) only hurt players
  if (opts && opts.hostile) return;

  // In PvP or as a Co-op Guest (Host is enemy authority), skip local enemy damage loop
  if (typeof mp !== 'undefined' && mp.active && (mp.isPvP() || mp.isGuest())) return;

  // Damage enemies within blast radius (snapshot array in case enemies die)
  const snapshot = [...enemies];
  let hitAny = false;
  for (const e of snapshot) {
    const ePos = e.group.position.clone().add(new THREE.Vector3(0, e.height * 0.5, 0));
    const d = ePos.distanceTo(centerPos);
    if (d <= radius) {
      const falloff = 1 - (d / radius) * 0.55;
      const dmg = Math.round(baseDmg * game.player.dmgMult * falloff);
      // Knockback away from blast
      const pushDir = e.group.position.clone().sub(centerPos);
      pushDir.y = 0;
      if (!game.inShootingRange && pushDir.lengthSq() > 0.001 && !e.isShieldNode) {
        pushDir.normalize();
        e.group.position.addScaledVector(pushDir, (1 - d / radius) * 3.2);
        resolveHorizontalCollisions(e.group.position, e.radius, e.hovers ? e.baseY : e.group.position.y);
      }
      damageEnemy(e, dmg, false, ePos, hitAny);
      hitAny = true;
    }
  }
}

function spawnPlayerRocket(origin, dir, weapon, fromRemote = false) {
  const grp = new THREE.Group();
  const core = new THREE.Mesh(ROCKET_CORE_GEO, ROCKET_BODY_MAT);
  const nose = new THREE.Mesh(ROCKET_NOSE_GEO, ROCKET_GLOW_MAT);
  nose.position.z = 0.48;
  const glow = new THREE.Mesh(ROCKET_GLOW_GEO, ROCKET_GLOW_MAT);
  glow.position.z = -0.38;
  grp.add(core, nose, glow);
  grp.position.copy(origin);
  grp.lookAt(origin.x + dir.x, origin.y + dir.y, origin.z + dir.z);
  scene.add(grp);

  const speed = weapon.projectileSpeed || 46;
  playerRockets.push({
    mesh: grp,
    vel: dir.clone().multiplyScalar(speed),
    speed,
    damage: weapon.damage,
    blastRadius: weapon.blastRadius,
    color: weapon.color,
    life: 4.5,
    trailTimer: 0,
    fromRemote
  });
}

function throwGrenade(remoteSpawnPos = null, remoteVel = null) {
  const p = game.player;
  const fromRemote = !!(remoteSpawnPos && remoteVel);
  if (!fromRemote) {
    if (p.grenadeCooldown > 0) return;
    p.grenadeCooldown = p.grenadeMaxCooldown / p.reloadSpeedMult;
    sfx.playJumpPad();
  }

  const model = createGrenadeMesh();
  const mesh = model.grp;
  let spawnPos, vel;
  if (fromRemote) {
    spawnPos = remoteSpawnPos.clone();
    vel = remoteVel.clone();
  } else {
    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(p.pitch, p.yaw, 0, 'YXZ'));
    spawnPos = p.pos.clone().addScaledVector(forward, 0.9);
    // Keep grenade outside arena perimeter & obstacles when throwing right up against a wall
    const gLimit = ARENA_HALF - 1.0 - GRENADE_RADIUS;
    spawnPos.x = Math.max(-gLimit, Math.min(gLimit, spawnPos.x));
    spawnPos.z = Math.max(-gLimit, Math.min(gLimit, spawnPos.z));
    for (const ob of obstacles) {
      if (
        spawnPos.x > ob.minX - GRENADE_RADIUS && spawnPos.x < ob.maxX + GRENADE_RADIUS &&
        spawnPos.z > ob.minZ - GRENADE_RADIUS && spawnPos.z < ob.maxZ + GRENADE_RADIUS &&
        spawnPos.y < ob.maxY + GRENADE_RADIUS
      ) {
        spawnPos.copy(p.pos);
        break;
      }
    }
    vel = forward.multiplyScalar(25).add(new THREE.Vector3(0, 6.5, 0));
    if (typeof mp !== 'undefined' && mp.active) {
      mp.onLocalGrenade(spawnPos, vel);
    }
  }
  mesh.position.copy(spawnPos);
  scene.add(mesh);
  mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
  grenades.push({
    mesh, vel, timer: 1.35, maxTimer: 1.35, fromRemote,
    lightMat: model.lightMat, haloMat: model.haloMat, halo: model.halo,
    spin: new THREE.Vector3(8 + Math.random() * 4, 3 + Math.random() * 3, 5 + Math.random() * 3),
    trailTimer: 0
  });
}

function createBulletTracer(startPos, endPos, color) {
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
  const geo = new THREE.BufferGeometry().setFromPoints([startPos, endPos]);
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  tracers.push({ line, mat, life: 0.09, maxLife: 0.09 });
}

function spawnHitParticles(pos, color, count = 10) {
  const mat = getParticleMaterial(color);
  for (let i = 0; i < count; i++) {
    let pt;
    if (particles.length >= MAX_PARTICLES) {
      pt = particles.shift();
      pt.mesh.material = mat;
    } else if (particlePool.length > 0) {
      pt = particlePool.pop();
      pt.mesh.material = mat;
      scene.add(pt.mesh);
    } else {
      const mesh = new THREE.Mesh(PARTICLE_GEO, mat);
      scene.add(mesh);
      pt = { mesh, vel: new THREE.Vector3(), life: 0 };
    }
    pt.mesh.position.copy(pos);
    pt.mesh.rotation.set(0, 0, 0);
    pt.vel.set(
      (Math.random() - 0.5) * 12,
      Math.random() * 9 + 2,
      (Math.random() - 0.5) * 12
    );
    pt.life = 0.45 + Math.random() * 0.25;
    particles.push(pt);
  }
}

function getSurfaceHeightAt(x, z) {
  let highest = 0;
  for (const ob of obstacles) {
    if (x >= ob.minX && x <= ob.maxX && z >= ob.minZ && z <= ob.maxZ && ob.maxY > highest) {
      highest = ob.maxY;
    }
  }
  return highest;
}

function spawnHealthPickup(x, z) {
  const baseY = getSurfaceHeightAt(x, z) + 1.0;
  const grp = new THREE.Group();
  const box = new THREE.Mesh(PICKUP_BOX_GEO, PICKUP_BOX_MAT);
  const ring = new THREE.Mesh(PICKUP_RING_GEO, PICKUP_RING_MAT);
  grp.add(box, ring);
  grp.position.set(x, baseY, z);
  scene.add(grp);
  pickups.push({ mesh: grp, x, z, baseY, bobPhase: Math.random() * Math.PI * 2 });
}

// ==================== INPUT HANDLING ====================
const keys = {};
const KEY_ACTIONS = {
  forward: ['前進', 'KeyW'], left: ['左移動', 'KeyA'],
  back: ['後退', 'KeyS'], right: ['右移動', 'KeyD'],
  jump: ['ジャンプ', 'Space'], sprint: ['ダッシュ', 'ShiftLeft'],
  slide: ['スライディング', 'KeyC'], reload: ['リロード', 'KeyR'],
  grenade: ['グレネード', 'KeyG'], knife: ['ナイフ切替', 'KeyF'],
  gun1: ['AR', 'Digit1'], gun2: ['ショットガン', 'Digit2'],
  gun3: ['スナイパー', 'Digit3'], gun4: ['ランチャー', 'Digit4']
};
const DEFAULT_KEYS = Object.fromEntries(Object.entries(KEY_ACTIONS).map(([action, [, code]]) => [action, code]));
const keyBindings = { ...DEFAULT_KEYS };
const gunActions = ['gun1', 'gun2', 'gun3', 'gun4'];
let rangeGuideStep = -1;

function actionHeld(action) {
  const code = keyBindings[action];
  return touchHeld.has(action) || keys[code] || (code === 'ShiftLeft' && keys.ShiftRight);
}

let mouseDownLeft = false;
let mouseDownRight = false;

window.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  keys[e.code] = true;

  if (!game.running || game.gameOver) return;

  // Scoreboard [Tab] in multiplayer
  if (e.code === 'Tab' && typeof mp !== 'undefined' && mp.active) {
    e.preventDefault();
    mp.setScoreboardVisible(true);
    return;
  }

  // Toggle BGM Mute [M]
  if (e.code === 'KeyM') {
    const isOn = sfx.toggleBgmMute();
    updateBgmMuteUI();
    showAnnouncement(isOn ? 'BGM: ON' : 'BGM: OFF');
    saveSettings();
    return;
  }

  // Pause menu is open: only the resume button should act (shop / next wave would stack on top of it)
  if (game.paused) return;

  // Toggle Shop [B]
  if (e.code === 'KeyB') {
    if (!game.inShootingRange) toggleShop();
    return;
  }

  // Close Shop [ESC]
  if (e.code === 'Escape' && game.inShop) {
    e.preventDefault();
    closeShop();
    return;
  }

  // Force start next wave during intermission [N]
  if (e.code === 'KeyN' && game.intermission) {
    if (typeof mp !== 'undefined' && mp.active) {
      mp.onPressNextWave();
      return;
    }
    if (game.inShop) closeShop();
    startWave(game.wave + 1);
    return;
  }

  if (game.inShop) {
    // Quick-buy shop upgrades with number keys [1]-[9]
    if (!e.repeat && e.code.startsWith('Digit')) {
      const idx = parseInt(e.code.slice(5), 10) - 1;
      if (idx >= 0 && idx < SHOP_ORDER.length) {
        buyUpgrade(SHOP_ORDER[idx]);
      }
    }
    return;
  }

  if (typeof mp !== 'undefined' && mp.active && mp.localDead) return;

  // Prevent Space (jump) from scrolling or activating any previously focused UI button
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();

  // Weapon Switch [1, 2, 3, 4]
  const gunIndex = gunActions.findIndex(action => keyBindings[action] === e.code);
  if (gunIndex !== -1) switchWeapon(gunIndex);
  if (e.code === keyBindings.knife && !e.repeat) {
    const p = game.player;
    switchWeapon(p.currentWeaponIdx === KNIFE_INDEX ? p.lastGunIdx : KNIFE_INDEX);
  }

  // Throw Plasma Grenade [G or Q]
  if (e.code === keyBindings.grenade || (keyBindings.grenade === 'KeyG' && e.code === 'KeyQ')) {
    throwGrenade();
  }

  // Reload [R]
  if (e.code === keyBindings.reload) startReload();

  // Slide Trigger [C] (Ctrl is not used: Ctrl+W would close the browser tab)
  if (e.code === keyBindings.slide && !game.player.isSliding && game.player.onGround) {
    tryStartSlide();
  }
});

window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
  if (e.code === 'Tab' && typeof mp !== 'undefined' && mp.active) {
    mp.setScoreboardVisible(false);
  }
});

// keyup never arrives for keys released while the window is unfocused (Alt+Tab etc.)
window.addEventListener('blur', () => {
  for (const code in keys) keys[code] = false;
  mouseDownLeft = false;
  mouseDownRight = false;
  setAds(false);
});

window.addEventListener('mousedown', (e) => {
  if (!game.running || game.paused || game.inShop || game.gameOver) return;
  if (typeof mp !== 'undefined' && mp.active && mp.localDead) return;
  if (document.pointerLockElement !== renderer.domElement) {
    requestLock();
    return;
  }
  if (e.button === 0) {
    mouseDownLeft = true;
    tryShoot();
  } else if (e.button === 2) {
    mouseDownRight = true;
    if (!game.player.isReloading) {
      setAds(true);
    }
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0) mouseDownLeft = false;
  if (e.button === 2) {
    mouseDownRight = false;
    setAds(false);
  }
});

window.addEventListener('wheel', (e) => {
  if (!game.running || game.paused || game.inShop || game.gameOver) return;
  const dir = e.deltaY > 0 ? 1 : -1;
  const p = game.player;
  const next = p.currentWeaponIdx === KNIFE_INDEX
    ? p.lastGunIdx
    : (p.currentWeaponIdx + dir + BASE_WEAPONS.length) % BASE_WEAPONS.length;
  switchWeapon(next);
});

window.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== renderer.domElement) return;
  if (!game.running || game.paused || game.inShop || game.gameOver) return;

  moveView(e.movementX, e.movementY);
});

function moveView(dx, dy, scale = 1) {
  const sens = 0.0022 * (game.player.isAds ? game.adsSensitivity : game.sensitivity) * scale;
  game.player.yaw -= dx * sens;
  const ySign = game.invertY ? 1 : -1;
  game.player.pitch += dy * sens * ySign;
  const maxPitch = Math.PI / 2 - 0.05;
  game.player.pitch = Math.max(-maxPitch, Math.min(maxPitch, game.player.pitch));
}

const touchDevice = matchMedia('(pointer: coarse), (hover: none)');
const touchControls = document.getElementById('touch-controls');
const touchStick = document.getElementById('touch-stick');
const touchHeld = new Set();
const touchMove = { x: 0, y: 0 };
const touchPointerReleases = [];
let touchScore = false;

function resetTouchInput() {
  touchPointerReleases.forEach(release => release());
  touchMove.x = touchMove.y = 0;
  touchStick.firstElementChild.style.transform = '';
  touchHeld.clear();
  if (touchScore && typeof mp !== 'undefined') mp.setScoreboardVisible(false);
  touchScore = false;
}

function bindTouchPointer(el, start, move, end) {
  let pointer = null;
  touchPointerReleases.push(() => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    if (end) end();
  });
  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' || pointer !== null) return;
    e.preventDefault();
    pointer = e.pointerId;
    el.setPointerCapture(pointer);
    start(e);
  });
  if (move) el.addEventListener('pointermove', e => {
    if (e.pointerId === pointer) move(e);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    el.addEventListener(type, e => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      if (end) end();
    });
  }
}

function setTouchStick(e) {
  const rect = touchStick.getBoundingClientRect();
  const radius = rect.width * 0.5;
  const x = (e.clientX - rect.left - radius) / radius;
  const y = (e.clientY - rect.top - rect.height * 0.5) / radius;
  const magnitude = Math.hypot(x, y);
  const scale = magnitude > 0.12 ? Math.min(1, magnitude) / magnitude : 0;
  touchMove.x = x * scale;
  touchMove.y = y * scale;
  touchStick.firstElementChild.style.transform = `translate(${touchMove.x * 32}px, ${touchMove.y * 32}px)`;
}
bindTouchPointer(touchStick, setTouchStick, setTouchStick, () => {
  touchMove.x = touchMove.y = 0;
  touchStick.firstElementChild.style.transform = '';
});

let touchLookX = 0;
let touchLookY = 0;
bindTouchPointer(document.getElementById('touch-look'), e => {
  touchLookX = e.clientX;
  touchLookY = e.clientY;
}, e => {
  moveView(e.clientX - touchLookX, e.clientY - touchLookY, 3);
  touchLookX = e.clientX;
  touchLookY = e.clientY;
});

function canTouchPlay() {
  return touchDevice.matches && game.running && !game.paused && !game.inShop && !game.gameOver;
}

const touchActions = {
  pause: [showPauseMenu],
  score: [() => { touchScore = true; mp.setScoreboardVisible(true); }, () => {
    touchScore = false;
    mp.setScoreboardVisible(false);
  }],
  shop: [toggleShop],
  next: [() => {
    if (!game.intermission) return;
    if (typeof mp !== 'undefined' && mp.active) mp.onPressNextWave();
    else startWave(game.wave + 1);
  }],
  aim: [() => setAds(!game.player.isAds)],
  fire: [() => { mouseDownLeft = true; tryShoot(); }, () => { mouseDownLeft = false; }],
  reload: [startReload],
  weapon: [() => {
    const p = game.player;
    switchWeapon(p.currentWeaponIdx === KNIFE_INDEX ? p.lastGunIdx : (p.currentWeaponIdx + 1) % BASE_WEAPONS.length);
  }],
  knife: [() => {
    const p = game.player;
    switchWeapon(p.currentWeaponIdx === KNIFE_INDEX ? p.lastGunIdx : KNIFE_INDEX);
  }],
  grenade: [() => throwGrenade()],
  sprint: [() => touchHeld.add('sprint'), () => touchHeld.delete('sprint')],
  jump: [() => touchHeld.add('jump'), () => touchHeld.delete('jump')],
  slide: [() => { if (game.player.onGround && !game.player.isSliding) tryStartSlide(); }]
};
const touchButtons = Object.fromEntries([...touchControls.querySelectorAll('button')].map(btn => [btn.dataset.touch, btn]));
for (const [action, button] of Object.entries(touchButtons)) {
  const [start, end] = touchActions[action];
  bindTouchPointer(button, () => {
    if (!canTouchPlay()) return;
    if (typeof mp !== 'undefined' && mp.active && mp.localDead && !['pause', 'score'].includes(action)) return;
    start();
  }, null, end);
}

function updateTouchControls() {
  const visible = canTouchPlay();
  if (!visible && !touchControls.classList.contains('hidden')) resetTouchInput();
  touchControls.classList.toggle('hidden', !visible);
  if (!visible) return;
  const inMp = typeof mp !== 'undefined' && mp.active;
  const dead = inMp && mp.localDead;
  if (dead && !touchControls.classList.contains('spectating')) resetTouchInput();
  touchControls.classList.toggle('spectating', dead);
  touchButtons.aim.classList.toggle('active', game.player.isAds);
  touchButtons.score.hidden = !inMp;
  touchButtons.shop.hidden = touchButtons.next.hidden = dead || !game.intermission;
}

window.addEventListener('blur', resetTouchInput);

function requestLock() {
  // Drop focus from any UI button/slider before resuming gameplay so Space cannot re-trigger it
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  if (touchDevice.matches) {
    game.paused = false;
    document.getElementById('menu-overlay').classList.add('hidden');
    return;
  }
  // Newer Chrome returns a Promise that rejects on failure (and may not fire 'pointerlockerror');
  // pause instead of running combat without mouse look
  const result = renderer.domElement.requestPointerLock();
  if (result && typeof result.catch === 'function') {
    result.catch(() => {
      if (document.pointerLockElement !== renderer.domElement) {
        showPauseMenu();
      }
    });
  }
}

function showPauseMenu() {
  if (!game.running || game.inShop || game.gameOver) return;
  game.paused = true;
  resetTouchInput();
  mouseDownLeft = false;
  mouseDownRight = false;
  setAds(false);
  document.getElementById('start-btn').textContent = '再開する';
  document.getElementById('menu-overlay').classList.add('is-paused');
  selectHomeTab('play');
  const inMp = typeof mp !== 'undefined' && mp.active;
  const quitBtn = document.getElementById('quit-btn');
  quitBtn.textContent = !inMp ? 'タイトルに戻る' : (mp.isHost && !mp.soloEvent ? 'ルームを閉じてタイトルへ' : (mp.soloEvent ? 'タイトルに戻る' : 'マッチから抜ける'));
  document.getElementById('end-match-btn').classList.toggle('hidden', !(inMp && mp.isHost));
  quitBtn.classList.remove('hidden');
  document.getElementById('multi-btn').classList.add('hidden');
  document.getElementById('title-boss-btn').classList.add('hidden');
  document.getElementById('menu-overlay').classList.remove('hidden');
}

// Re-locking can be refused (e.g. right after leaving the shop); pause instead of running without mouse control
document.addEventListener('pointerlockerror', () => {
  showPauseMenu();
});

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== renderer.domElement) {
    for (const code in keys) keys[code] = false;
    mouseDownLeft = false;
    mouseDownRight = false;
    setAds(false);
    showPauseMenu();
  } else {
    game.paused = false;
    document.getElementById('menu-overlay').classList.add('hidden');
  }
});

// ==================== PLAYER ACTIONS & COMBAT ====================
function initWeapons() {
  game.player.lastGunIdx = 0;
  game.player.weapons = [...BASE_WEAPONS, KNIFE].map(w => ({
    ...w,
    ammo: w.magSize,
    maxAmmo: w.magSize
  }));
}

function getCurrentWeapon() {
  return game.player.weapons[game.player.currentWeaponIdx];
}

function switchWeapon(idx) {
  if (idx === game.player.currentWeaponIdx) return;
  game.player.currentWeaponIdx = idx;
  if (idx !== KNIFE_INDEX) game.player.lastGunIdx = idx;
  vmState.kick = 0;
  game.player.isReloading = false;
  document.getElementById('reload-bar-wrap').classList.add('hidden');
  setAds(false);

  if (idx === KNIFE_INDEX) advanceRangeGuide('knife');
  weaponMeshes.forEach((m, i) => {
    m.visible = i === idx;
  });
  vmState.switchT = 1;

  document.querySelectorAll('.w-slot').forEach((el, i) => {
    el.classList.toggle('active', i === idx);
  });

  updateWeaponHUD();
}

function setAds(active) {
  const w = getCurrentWeapon();
  if (active && (game.player.isReloading || w?.meleeRange)) active = false;
  game.player.isAds = active;
  const scopeOverlay = document.getElementById('scope-overlay');
  const crosshair = document.getElementById('crosshair');

  const adsScope = document.getElementById('ads-scope');
  if (active && w && w.scoped) {
    scopeOverlay.classList.remove('hidden');
    adsScope.classList.remove('active');
    crosshair.classList.add('hidden');
    weaponGroup.visible = false;
  } else if (active && w) {
    // Simple sight picture for the other weapons
    scopeOverlay.classList.add('hidden');
    adsScope.dataset.weapon = w.id;
    adsScope.classList.add('active');
    crosshair.classList.add('hidden');
    weaponGroup.visible = false;
  } else {
    scopeOverlay.classList.add('hidden');
    adsScope.classList.remove('active');
    crosshair.classList.remove('hidden');
    weaponGroup.visible = true;
  }
}

function startReload() {
  const w = getCurrentWeapon();
  if (w.meleeRange || game.player.isReloading || w.ammo >= w.maxAmmo) return;

  setAds(false);
  game.player.isReloading = true;
  game.player.reloadTimer = w.reloadTime / game.player.reloadSpeedMult;
  advanceRangeGuide('reload');
  sfx.playReload();
  document.getElementById('reload-bar-wrap').classList.remove('hidden');
}

function tryStartSlide() {
  const p = game.player;
  if (p.stamina < 20) return;

  // Compute movement input direction
  const forward = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
  const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
  const moveDir = new THREE.Vector3();
  if (actionHeld('forward')) moveDir.add(forward);
  if (actionHeld('back')) moveDir.sub(forward);
  if (actionHeld('right')) moveDir.add(right);
  if (actionHeld('left')) moveDir.sub(right);
  moveDir.addScaledVector(forward, -touchMove.y).addScaledVector(right, touchMove.x);

  if (moveDir.lengthSq() < 0.01) {
    moveDir.copy(forward);
  } else {
    moveDir.normalize();
  }

  p.isSliding = true;
  p.slideTimer = 0.65;
  p.slideDir.copy(moveDir);
  p.stamina = Math.max(0, p.stamina - 22);
  sfx.playSlide();
}

const raycaster = new THREE.Raycaster();
let muzzleFlashTimeout = null;
let hitmarkerTimeout = null;
let damageOverlayTimeout = null;
let healOverlayTimeout = null;

function tryShoot() {
  const p = game.player;
  const w = getCurrentWeapon();
  if (p.isReloading || p.fireCooldown > 0) return;

  if (!w.meleeRange && w.ammo <= 0) {
    startReload();
    return;
  }

  p.fireCooldown = w.fireRate / p.fireRateMult;
  sfx.playShoot(w.id);
  vmState.kick = 1;

  // Recoil & Muzzle Flash
  if (!w.meleeRange) {
    if (!game.cheatMode) w.ammo--;
    advanceRangeGuide('shoot');
    p.recoilOffset = Math.min(0.14, p.recoilOffset + w.recoilPitch);
    weaponGroup.position.z = -0.34;
    vmState.glow = 1;
    muzzleFlashMesh.visible = !p.isAds && game.flashStrength > 0;
    muzzleFlashMesh.children[0].material.opacity = 0.92 * game.flashStrength;
    muzzleLight.color.setHex(w.color);
    muzzleLight.intensity = 3 * game.flashStrength;
    if (muzzleFlashTimeout) clearTimeout(muzzleFlashTimeout);
    muzzleFlashTimeout = setTimeout(() => {
      muzzleFlashMesh.visible = false;
      muzzleLight.intensity = 0;
      muzzleFlashTimeout = null;
    }, 45);
  }

  // Collect all raycast targets (enemies + PvP remote players + arena walls)
  const enemyTargets = [];
  enemies.forEach(e => {
    enemyTargets.push(...e.hitMeshes);
  });
  const mpActive = typeof mp !== 'undefined' && mp.active;
  const pvpTargets = mpActive && mp.isPvP() ? mp.getRemoteHitMeshes() : [];
  const allTargets = [...enemyTargets, ...pvpTargets, ...shootableMeshes];

  // Muzzle world position for tracer start
  const tracerStart = w.meleeRange ? null : new THREE.Vector3(0.22, -0.15, -0.8).applyMatrix4(camera.matrixWorld);

  const spread = p.isAds ? w.adsSpread : w.spread;
  // Aggregate multi-pellet hits per target so shotgun blasts play one crisp hit SFX / number / hitmarker
  const pelletHits = w.pellets > 1 ? new Map() : null;
  const pvpPelletHits = w.pellets > 1 ? new Map() : null;

  for (let i = 0; i < w.pellets; i++) {
    const rx = (Math.random() - 0.5) * spread * 2;
    const ry = (Math.random() - 0.5) * spread * 2;

    raycaster.setFromCamera(new THREE.Vector2(rx, ry), camera);
    const hits = raycaster.intersectObjects(allTargets, false);

    // Ignore enemies already killed by an earlier pellet of this same shot
    const hit = hits.find(h => !(h.object.userData.enemy && h.object.userData.enemy.hp <= 0));
    if (w.meleeRange && (!hit || hit.distance > w.meleeRange)) continue;

    if (w.explosive) {
      // Fire a real flying plasma rocket; detonate immediately only at point-blank range so it never spawns inside a wall/enemy
      if (hit && hit.distance < 1.8) {
        triggerExplosion(hit.point, w.blastRadius, w.damage, w.color, 0);
      } else {
        const dir = raycaster.ray.direction.clone().normalize();
        const spawnPos = camera.position.clone().addScaledVector(dir, 1.1);
        spawnPlayerRocket(spawnPos, dir, w);
        if (mpActive) mp.onLocalRocket(spawnPos, dir, w);
      }
      continue;
    }

    if (hit) {
      const uData = hit.object.userData;
      if (uData && uData.remotePlayerId && mpActive) {
        const targetId = uData.remotePlayerId;
        const isHead = !w.meleeRange && !!uData.isHead;
        const dmg = Math.round(w.damage * p.dmgMult * (isHead ? w.headshotMult : 1.0));
        if (pvpPelletHits) {
          const prev = pvpPelletHits.get(targetId);
          if (prev) {
            prev.dmg += dmg;
            if (isHead) { prev.isHead = true; prev.point = hit.point; }
          } else {
            pvpPelletHits.set(targetId, { dmg, isHead, point: hit.point });
          }
        } else {
          mp.onLocalHitPlayer(targetId, dmg, isHead, hit.point, w.name);
        }
      } else if (uData && uData.enemy) {
        const enemy = uData.enemy;
        const isHead = !w.meleeRange && uData.isHead;
        const dmg = Math.round(w.damage * p.dmgMult * (isHead ? w.headshotMult : 1.0));
        if (pelletHits) {
          const prev = pelletHits.get(enemy);
          if (prev) {
            prev.dmg += dmg;
            if (isHead) {
              prev.isHead = true;
              prev.point = hit.point;
            }
          } else {
            pelletHits.set(enemy, { dmg, isHead, point: hit.point });
          }
        } else if (mpActive && mp.isGuest()) {
          mp.onGuestHitEnemy(enemy, dmg, isHead, hit.point);
        } else {
          damageEnemy(enemy, dmg, isHead, hit.point);
        }
      } else {
        // Wall spark
        spawnHitParticles(hit.point, w.color, 3);
      }
    }

    if (tracerStart) {
      const endPoint = hit ? hit.point : raycaster.ray.at(120, new THREE.Vector3());
      createBulletTracer(tracerStart, endPoint, w.color);
      if (mpActive && i === 0) mp.onLocalTracer(tracerStart, endPoint, w.color);
    }
  }

  if (pvpPelletHits && pvpPelletHits.size > 0 && mpActive) {
    let anyHeadshot = false;
    for (const info of pvpPelletHits.values()) {
      if (info.isHead) anyHeadshot = true;
    }
    sfx.playHit(anyHeadshot);
    for (const [targetId, info] of pvpPelletHits.entries()) {
      mp.onLocalHitPlayer(targetId, info.dmg, info.isHead, info.point, w.name, true, anyHeadshot);
    }
  }

  if (pelletHits && pelletHits.size > 0) {
    let anyHeadshot = false;
    for (const info of pelletHits.values()) {
      if (info.isHead) anyHeadshot = true;
    }
    sfx.playHit(anyHeadshot);
    for (const [enemy, info] of pelletHits.entries()) {
      if (mpActive && mp.isGuest()) {
        mp.onGuestHitEnemy(enemy, info.dmg, info.isHead, info.point, true, anyHeadshot);
      } else {
        damageEnemy(enemy, info.dmg, info.isHead, info.point, true, anyHeadshot);
      }
    }
  }

  updateWeaponHUD();
  if (!w.meleeRange && w.ammo === 0) {
    startReload();
  }
}

function showShieldBlocked(hitPoint, silentHit = false) {
  if (!silentHit) sfx.playHit(false);
  spawnHitParticles(hitPoint, 0x66ccff, 4);
  spawnFloatingDamage(hitPoint, 0, false, 'SHIELD');
}

function damageEnemy(enemy, dmg, isHeadshot, hitPoint, silentHit = false, forceHeadshotMarker = false, skipHostStat = false) {
  if (enemy.hp <= 0) return;
  if (enemy.isRaidBoss && enemy.shielded) {
    showShieldBlocked(hitPoint, silentHit);
    return;
  }

  enemy.hp -= dmg;
  if (!skipHostStat && typeof mp !== 'undefined' && mp.active && mp.isHost && mp.isCoop()) {
    mp.recordHostCoopDamage(dmg, enemy.hp <= 0);
  }
  if (!silentHit) sfx.playHit(isHeadshot);
  spawnHitParticles(hitPoint, isHeadshot ? 0xffdd00 : enemy.color, isHeadshot ? 12 : 6);
  spawnFloatingDamage(hitPoint, dmg, isHeadshot);

  if (game.inShootingRange && enemy.hp <= 0) {
    enemy.hp = enemy.maxHp;
    game.totalKills++;
    document.getElementById('range-target-count').textContent = game.totalKills;
    sfx.playKill();
  }

  // Update Enemy Health Bar (anchored to left edge)
  const ratio = Math.max(0, enemy.hp / enemy.maxHp);
  const scaleX = Math.max(0.001, ratio);
  enemy.hpFg.scale.x = scaleX;
  enemy.hpFg.position.x = -(1 - scaleX) * (enemy.hpBarWidth * 0.5);
  if (enemy.isBoss) {
    updateBossHUD();
  }

  // Hitmarker UI
  const hm = HUD.hitmarker;
  hm.classList.remove('hidden');
  hm.classList.toggle('headshot', isHeadshot || forceHeadshotMarker);
  if (hitmarkerTimeout) clearTimeout(hitmarkerTimeout);
  hitmarkerTimeout = setTimeout(() => {
    hm.classList.add('hidden');
    hitmarkerTimeout = null;
  }, 130);

  if (enemy.hp <= 0) {
    killEnemy(enemy, isHeadshot);
  }
}

function getComboMult() {
  return Math.min(3.0, 1.0 + Math.floor(game.comboCount / 2) * 0.25);
}

function killEnemy(enemy, isHeadshot) {
  sfx.playKill();
  const idx = enemies.indexOf(enemy);
  if (idx !== -1) enemies.splice(idx, 1);

  const deathPos = enemy.group.position.clone().add(new THREE.Vector3(0, 1.4, 0));
  spawnHitParticles(deathPos, enemy.color, enemy.isBoss ? 55 : 22);
  removeAndDispose(enemy.group);

  if (enemy.isBoss) {
    updateBossHUD();
  }

  // Chance to drop a health pickup (guaranteed on Boss)
  if (enemy.isBoss || Math.random() < 0.22) {
    spawnHealthPickup(enemy.group.position.x, enemy.group.position.z);
  }

  // Combo streak update
  game.comboCount++;
  game.comboTimer = game.comboMaxTime;
  const comboMult = getComboMult();

  // Rewards
  const hsBonus = isHeadshot ? 1.5 : 1.0;
  const gainedScore = Math.round(enemy.score * hsBonus * comboMult);
  const gainedCredits = Math.round(enemy.credits * hsBonus * (1 + (comboMult - 1) * 0.5));

  game.score += gainedScore;
  if (!game.cheatMode && game.score > game.bestScore) {
    game.bestScore = game.score;
    storageSet(STORAGE_KEYS.best, String(game.bestScore));
  }
  game.credits += gainedCredits;
  game.totalKills++;
  if (isHeadshot) game.headshotKills++;

  addKillFeed(enemy.name, isHeadshot, gainedCredits, comboMult);
  updateTopHUD();

  if (typeof mp !== 'undefined' && mp.active && mp.isHost) {
    mp.onHostEnemyKilled(enemy, isHeadshot, gainedCredits);
    if (enemy.isRaidBoss) {
      mp.onRaidBossDefeated();
      return;
    }
    if (mp.mode === 'event_boss') return; // Event Boss mode ends only when APEX OVERLORD falls
  }

  // Check if wave cleared
  if (!game.gameOver && enemies.length === 0 && game.enemiesRemainingToSpawn <= 0 && !game.intermission) {
    onWaveCleared();
  }
}

function spawnFloatingDamage(worldPos, dmg, isCrit, text = null) {
  const projected = worldPos.clone().project(camera);
  if (projected.z > 1) return;

  const x = (projected.x * 0.5 + 0.5) * window.innerWidth + (Math.random() - 0.5) * 28;
  const y = (-(projected.y * 0.5) + 0.5) * window.innerHeight + (Math.random() - 0.5) * 24;

  const el = document.createElement('div');
  el.className = 'dmg-num' + (isCrit ? ' crit' : '') + (text ? ' shield' : '');
  el.textContent = text || (isCrit ? `CRITICAL ${dmg}!` : dmg);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;

  const container = document.getElementById('damage-numbers');
  container.appendChild(el);
  setTimeout(() => el.remove(), 750);
}

function addKillFeed(enemyName, isHs, credits, comboMult = 1.0) {
  const feed = document.getElementById('kill-feed');
  const item = document.createElement('div');
  item.className = 'kill-item' + (isHs ? ' hs' : '');
  const comboTag = comboMult > 1.0 ? ` [x${comboMult.toFixed(2)}]` : '';
  item.textContent = `${isHs ? 'HEADSHOT! ' : '撃破: '}${enemyName}${comboTag} (+¥${credits})`;
  feed.appendChild(item);
  setTimeout(() => item.remove(), 3200);
}

function updateBossHUD() {
  const boss = enemies.find(e => e.isBoss);
  const container = document.getElementById('boss-bar-container');
  if (!boss) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');
  const phaseTag = boss.isRaidBoss ? ` [PHASE ${boss.bossPhase || 1}/3]` : '';
  const pylonsLeft = boss.shielded ? enemies.filter(n => n.isShieldNode && n.hp > 0).length : 0;
  const shieldTag = boss.shielded ? ` [SHIELD // パイロン残り ${pylonsLeft}]` : '';
  container.classList.toggle('shielded', !!boss.shielded);
  document.getElementById('boss-name').textContent = `${boss.name}${phaseTag}${shieldTag} // HP ${Math.max(0, Math.ceil(boss.hp)).toLocaleString()} / ${boss.maxHp.toLocaleString()}`;
  const pct = Math.max(0, Math.min(100, (boss.hp / boss.maxHp) * 100));
  document.getElementById('boss-hp-fill').style.width = `${pct}%`;
}

// ==================== WAVE MANAGEMENT ====================
function startWave(waveNum) {
  game.wave = waveNum;
  game.intermission = false;
  document.getElementById('shop-prompt').classList.add('hidden');
  sfx.setBgmIntensity(true);

  // Clear leftover health pickups from the previous wave
  pickups.forEach(pk => removeAndDispose(pk.mesh));
  pickups.length = 0;

  const mpCountScale = (typeof mp !== 'undefined' && mp.active && mp.isCoop() && mp.isHost)
    ? mp.getCoopCountScale()
    : 1;
  const totalWaveEnemies = Math.round((6 + waveNum * 4) * mpCountScale);
  game.enemiesRemainingToSpawn = totalWaveEnemies;
  game.spawnTimer = 0.5;

  const c = game.contract;
  if (c.pending) {
    c.pending = false;
    c.active = true;
    c.elitesToSpawn = Math.min(getContractEliteCount(waveNum), totalWaveEnemies);
  }
  const contractTag = c.active ? ' // CONTRACT ACTIVE' : '';

  // Spawn OMEGA TITAN Boss every 5th wave
  let announce = `WAVE ${waveNum} // START!${contractTag}`;
  if (waveNum % 5 === 0) {
    spawnEnemy('boss');
    announce = `WAVE ${waveNum} // BOSS APPROACHING!${contractTag}`;
  }
  showAnnouncement(announce);
  updateTopHUD();
  updateStatusTags();
  if (typeof mp !== 'undefined' && mp.active && mp.isHost) {
    mp.broadcastCoopWave(announce);
  }
}

function onWaveCleared() {
  if (game.gameOver) return;
  game.intermission = true;
  game.intermissionTimer = 14.0;
  sfx.setBgmIntensity(false);

  // Clear leftover enemy projectiles so late shots cannot hit the player during intermission
  enemyProjectiles.forEach(pr => removeAndDispose(pr.mesh));
  enemyProjectiles.length = 0;
  const waveBonus = 60 + game.wave * 25;
  game.credits += waveBonus;

  let contractText = '';
  const c = game.contract;
  if (c.active) {
    const payout = Math.round(c.deposit * CONTRACT_PAYOUT_MULT);
    game.credits += payout;
    contractText = ` // CONTRACT COMPLETE +¥${payout.toLocaleString()}`;
    c.active = false;
    c.deposit = 0;
    c.elitesToSpawn = 0;
  }

  // Refill ammo and cancel any in-progress reload on wave clear
  game.player.isReloading = false;
  game.player.reloadTimer = 0;
  document.getElementById('reload-bar-wrap').classList.add('hidden');
  document.getElementById('reload-bar').style.width = '0%';
  game.player.weapons.forEach(w => { w.ammo = w.maxAmmo; });
  updateWeaponHUD();
  updateTopHUD();
  updateStatusTags();

  const clearMsg = `WAVE ${game.wave} CLEARED! (+¥${waveBonus})${contractText}`;
  showAnnouncement(clearMsg);
  document.getElementById('shop-prompt').classList.remove('hidden');
  if (typeof mp !== 'undefined' && mp.active && mp.isHost) {
    mp.onHostCoopWaveCleared(waveBonus, clearMsg);
  }
}

let announceTimeout = null;
function showAnnouncement(text) {
  const el = document.getElementById('announcement');
  el.textContent = text;
  el.classList.add('show');
  if (announceTimeout) clearTimeout(announceTimeout);
  announceTimeout = setTimeout(() => {
    el.classList.remove('show');
    announceTimeout = null;
  }, 2600);
}

// ==================== PLAYER DAMAGE & HEALING ====================
const damageIndicators = [];

function spawnDamageIndicator(sourcePos) {
  if (!sourcePos) return;
  const container = document.getElementById('damage-indicators');
  const el = document.createElement('div');
  el.className = 'dmg-indicator';
  container.appendChild(el);
  const ind = { el, sourcePos: sourcePos.clone(), life: 0.85, maxLife: 0.85 };
  damageIndicators.push(ind);
  updateDamageIndicatorTransform(ind);
}

function updateDamageIndicatorTransform(ind) {
  const p = game.player;
  const dx = ind.sourcePos.x - p.pos.x;
  const dz = ind.sourcePos.z - p.pos.z;
  const cosYaw = Math.cos(p.yaw);
  const sinYaw = Math.sin(p.yaw);
  const localForward = -dx * sinYaw - dz * cosYaw;
  const localRight = dx * cosYaw - dz * sinYaw;
  const angleDeg = Math.atan2(localRight, localForward) * (180 / Math.PI);
  ind.el.style.transform = `rotate(${angleDeg.toFixed(1)}deg)`;
  ind.el.style.opacity = String(Math.max(0, ind.life / ind.maxLife));
}

function updateDamageIndicators(dt) {
  for (let i = damageIndicators.length - 1; i >= 0; i--) {
    const ind = damageIndicators[i];
    ind.life -= dt;
    if (ind.life <= 0) {
      ind.el.remove();
      damageIndicators.splice(i, 1);
    } else {
      updateDamageIndicatorTransform(ind);
    }
  }
}

function takePlayerDamage(amount, sourcePos = null, meta = null) {
  if (game.cheatMode || game.inShootingRange || game.gameOver || game.player.invulnTimer > 0) return;
  if (typeof mp !== 'undefined' && mp.active && mp.localDead) return;
  game.player.hp = Math.max(0, game.player.hp - amount);
  sfx.playHurt();
  game.shakeIntensity = Math.min(0.45, game.shakeIntensity + 0.16);
  if (sourcePos) spawnDamageIndicator(sourcePos);

  const overlay = document.getElementById('damage-overlay');
  overlay.style.opacity = String(game.flashStrength);
  if (damageOverlayTimeout) clearTimeout(damageOverlayTimeout);
  damageOverlayTimeout = setTimeout(() => {
    overlay.style.opacity = '0';
    damageOverlayTimeout = null;
  }, 180);

  updateHealthHUD();

  if (game.player.hp <= 0) {
    if (game.player.reviveTokens > 0) {
      revivePlayer();
    } else if (typeof mp !== 'undefined' && mp.active) {
      mp.onLocalDeath(meta);
    } else {
      triggerGameOver();
    }
  }
}

function revivePlayer() {
  const p = game.player;
  p.reviveTokens--;
  p.hp = Math.ceil(p.maxHp * 0.5);
  p.invulnTimer = 2.5;
  // Blast runs at the start of next frame: we may be inside the enemy/projectile update loops here
  p.reviveBlastPending = true;

  healPlayer(0);
  showAnnouncement('REVIVE CHIP ACTIVATED!');
  updateStatusTags();
}

function healPlayer(amount) {
  game.player.hp = Math.min(game.player.maxHp, game.player.hp + amount);
  const overlay = document.getElementById('heal-overlay');
  overlay.style.opacity = String(game.flashStrength);
  if (healOverlayTimeout) clearTimeout(healOverlayTimeout);
  healOverlayTimeout = setTimeout(() => {
    overlay.style.opacity = '0';
    healOverlayTimeout = null;
  }, 240);
  updateHealthHUD();
}

function triggerGameOver() {
  game.gameOver = true;
  mouseDownLeft = false;
  mouseDownRight = false;
  setAds(false);
  sfx.stopBGM();
  if (document.pointerLockElement) document.exitPointerLock();

  document.getElementById('final-wave').textContent = game.wave;
  document.getElementById('final-score').textContent = game.score.toLocaleString();
  document.getElementById('final-kills').textContent = game.totalKills;
  const hsRate = game.totalKills > 0 ? Math.round((game.headshotKills / game.totalKills) * 100) : 0;
  document.getElementById('final-hs').textContent = `${hsRate}%`;

  const rank = recordCurrentRun();
  const isNewBest = game.score > game.runStartBest;
  const badge = document.getElementById('gameover-record-badge');
  if (isNewBest) {
    badge.textContent = 'NEW HIGH SCORE!';
    badge.className = 'record-badge new';
  } else {
    const bestText = `ハイスコア ${game.bestScore.toLocaleString()}`;
    badge.textContent = rank >= 0 ? `今回の順位 #${rank + 1}  //  ${bestText}` : bestText;
    badge.className = 'record-badge';
  }
  renderRecords(document.getElementById('gameover-records'), rank);
  renderRecords(document.getElementById('menu-records'), -1);

  document.getElementById('gameover-overlay').classList.remove('hidden');
}

// Saves the current run to the high-score list; returns its rank index, or -1
function recordCurrentRun() {
  if (game.cheatMode || game.inShootingRange || game.score <= 0) return -1;
  const hsRate = game.totalKills > 0 ? Math.round((game.headshotKills / game.totalKills) * 100) : 0;
  const d = new Date();
  return saveRecord({
    score: game.score,
    wave: game.wave,
    kills: game.totalKills,
    hs: hsRate,
    date: `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
  });
}

function renderRecords(listEl, highlightIdx) {
  const records = loadRecords();
  listEl.innerHTML = '';
  if (records.length === 0) {
    const li = document.createElement('li');
    li.className = 'records-empty';
    li.textContent = 'まだ記録がありません';
    listEl.appendChild(li);
    return;
  }
  records.forEach((r, i) => {
    const li = document.createElement('li');
    if (i === highlightIdx) li.classList.add('current');
    const cells = [
      ['rec-rank', `#${i + 1}`],
      ['rec-score', r.score.toLocaleString()],
      ['rec-meta', `WAVE ${r.wave} / ${r.kills} KILLS`],
      ['rec-date', r.date || '']
    ];
    cells.forEach(([cls, text]) => {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = text;
      li.appendChild(span);
    });
    listEl.appendChild(li);
  });
}

// ==================== COLLISION RESOLUTION ====================
function resolveHorizontalCollisions(pos, radius, feetY) {
  // Arena perimeter bounds
  const limit = ARENA_HALF - 1.2 - radius;
  pos.x = Math.max(-limit, Math.min(limit, pos.x));
  pos.z = Math.max(-limit, Math.min(limit, pos.z));

  // Interior obstacles
  for (const ob of obstacles) {
    // Only collide horizontally if entity's feet are below the top of the obstacle
    if (feetY < ob.maxY - 0.25) {
      const closestX = Math.max(ob.minX, Math.min(pos.x, ob.maxX));
      const closestZ = Math.max(ob.minZ, Math.min(pos.z, ob.maxZ));
      const dx = pos.x - closestX;
      const dz = pos.z - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < radius * radius) {
        const dist = Math.sqrt(distSq);
        if (dist > 0.0001) {
          const overlap = radius - dist;
          pos.x += (dx / dist) * overlap;
          pos.z += (dz / dist) * overlap;
        } else {
          // Center ended up inside box: push out through the nearest face
          const penLeft = pos.x - ob.minX;
          const penRight = ob.maxX - pos.x;
          const penBack = pos.z - ob.minZ;
          const penFront = ob.maxZ - pos.z;
          const minPen = Math.min(penLeft, penRight, penBack, penFront);
          if (minPen === penLeft) pos.x = ob.minX - radius;
          else if (minPen === penRight) pos.x = ob.maxX + radius;
          else if (minPen === penBack) pos.z = ob.minZ - radius;
          else pos.z = ob.maxZ + radius;
        }
      }
    }
  }
}

function getGroundHeightAt(x, z, feetY) {
  let highest = 0;
  for (const ob of obstacles) {
    if (x >= ob.minX - 0.3 && x <= ob.maxX + 0.3 && z >= ob.minZ - 0.3 && z <= ob.maxZ + 0.3) {
      if (feetY >= ob.maxY - 0.55 && ob.maxY > highest) {
        highest = ob.maxY;
      }
    }
  }
  return highest;
}

// ==================== UPDATE LOOP ====================
// Scratch vectors reused across frames to avoid per-frame GC allocations
const _pForward = new THREE.Vector3();
const _pRight = new THREE.Vector3();
const _pMoveInput = new THREE.Vector3();
const _eMuzzlePos = new THREE.Vector3();
const _eAimPos = new THREE.Vector3();
const _eFireMuzzle = new THREE.Vector3();
const _eToPlayer = new THREE.Vector3();
const _eSpreadTarget = new THREE.Vector3();
const _ePrevPos = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);

function updatePlayer(dt) {
  const p = game.player;

  // Automatic fire if holding mouse button with Assault Rifle
  if (p.fireCooldown > 0) p.fireCooldown -= dt;
  if (mouseDownLeft && getCurrentWeapon().auto && p.fireCooldown <= 0 && !p.isReloading) {
    tryShoot();
  }

  // Grenade cooldown & HUD
  if (p.grenadeCooldown > 0) {
    p.grenadeCooldown = Math.max(0, p.grenadeCooldown - dt);
  }
  const gMax = p.grenadeMaxCooldown / p.reloadSpeedMult;
  const gPct = Math.round(((gMax - p.grenadeCooldown) / gMax) * 100);
  if (gPct !== hudCache.grenadePct) {
    hudCache.grenadePct = gPct;
    HUD.grenadeBar.style.width = `${gPct}%`;
  }
  const gText = p.grenadeCooldown <= 0 ? 'READY' : `${p.grenadeCooldown.toFixed(1)}s`;
  if (gText !== hudCache.grenadeText) {
    hudCache.grenadeText = gText;
    HUD.grenadeText.textContent = gText;
  }

  // Combo timer decay
  if (game.comboTimer > 0) {
    game.comboTimer -= dt;
    if (game.comboTimer <= 0) {
      game.comboCount = 0;
      game.comboTimer = 0;
    }
  }
  const comboValText = `x${getComboMult().toFixed(2)}`;
  if (comboValText !== hudCache.comboVal) {
    hudCache.comboVal = comboValText;
    HUD.comboVal.textContent = comboValText;
  }
  const comboPct = Math.round((game.comboTimer / game.comboMaxTime) * 1000) / 10;
  if (comboPct !== hudCache.comboPct) {
    hudCache.comboPct = comboPct;
    HUD.comboBar.style.width = `${comboPct}%`;
  }

  // Reloading timer
  if (p.isReloading) {
    const w = getCurrentWeapon();
    p.reloadTimer -= dt;
    const totalTime = w.reloadTime / p.reloadSpeedMult;
    const pct = Math.min(100, Math.max(0, Math.round(((totalTime - p.reloadTimer) / totalTime) * 1000) / 10));
    if (pct !== hudCache.reloadPct) {
      hudCache.reloadPct = pct;
      HUD.reloadBar.style.width = `${pct}%`;
    }

    if (p.reloadTimer <= 0) {
      p.isReloading = false;
      w.ammo = w.maxAmmo;
      HUD.reloadBarWrap.classList.add('hidden');
      hudCache.reloadPct = -1;
      updateWeaponHUD();
      if (mouseDownRight) setAds(true);
    }
  }

  // Revive shockwave: clear incoming plasma and blast nearby enemies away
  if (p.reviveBlastPending) {
    p.reviveBlastPending = false;
    enemyProjectiles.forEach(pr => removeAndDispose(pr.mesh));
    enemyProjectiles.length = 0;
    const blastPos = new THREE.Vector3(p.pos.x, p.pos.y - p.currentEyeHeight + 1.0, p.pos.z);
    triggerExplosion(blastPos, 12, 250, 0x00ff88);
  }

  // Post-revive invulnerability
  if (p.invulnTimer > 0) {
    p.invulnTimer = Math.max(0, p.invulnTimer - dt);
    if (p.invulnTimer === 0) updateStatusTags();
  }

  // Passive HP regeneration upgrade
  if (p.hpRegenLevel > 0 && p.hp < p.maxHp) {
    p.hp = Math.min(p.maxHp, p.hp + p.hpRegenLevel * AUTO_REPAIR_HP_PER_LEVEL * dt);
    updateHealthHUD();
  }

  // Movement Input
  const sinYaw = Math.sin(p.yaw);
  const cosYaw = Math.cos(p.yaw);
  _pForward.set(-sinYaw, 0, -cosYaw);
  _pRight.set(cosYaw, 0, -sinYaw);
  const moveInput = _pMoveInput.set(0, 0, 0);
  if (actionHeld('forward')) moveInput.add(_pForward);
  if (actionHeld('back')) moveInput.sub(_pForward);
  if (actionHeld('right')) moveInput.add(_pRight);
  if (actionHeld('left')) moveInput.sub(_pRight);
  moveInput.addScaledVector(_pForward, -touchMove.y).addScaledVector(_pRight, touchMove.x);
  if (moveInput.lengthSq() > 0) {
    moveInput.normalize();
    advanceRangeGuide('move');
  }

  // Sprinting & Sliding logic
  const wantsSprint = actionHeld('sprint');
  // Once stamina runs out, sprint stays off until it recovers to 25%, instead of toggling every frame
  if (p.stamina <= 0) p.sprintExhausted = true;
  else if (p.sprintExhausted && p.stamina >= p.maxStamina * 0.25) p.sprintExhausted = false;
  p.isSprinting = wantsSprint && moveInput.lengthSq() > 0 && !p.isSliding && !p.isAds && !p.sprintExhausted;

  let moveSpeed = 12.5 * p.moveSpeedMult;
  let stateLabel = 'WALKING';

  if (p.isSliding) {
    p.slideTimer -= dt;
    moveSpeed = 24.5 * p.moveSpeedMult;
    p.vel.x = p.slideDir.x * moveSpeed;
    p.vel.z = p.slideDir.z * moveSpeed;
    stateLabel = 'SLIDING';
    if (p.slideTimer <= 0) p.isSliding = false;
  } else if (!p.onGround && p.airSlideBoost) {
    // Preserve slide-jump momentum in mid-air with gentle directional steering
    p.stamina = Math.min(p.maxStamina, p.stamina + 26 * dt);
    const steerTargetX = moveInput.x * 16.0 * p.moveSpeedMult;
    const steerTargetZ = moveInput.z * 16.0 * p.moveSpeedMult;
    const steerRate = moveInput.lengthSq() > 0 ? Math.min(1, dt * 1.6) : Math.min(1, dt * 0.4);
    p.vel.x += (steerTargetX - p.vel.x) * steerRate;
    p.vel.z += (steerTargetZ - p.vel.z) * steerRate;
    stateLabel = 'SLIDE JUMP';
  } else {
    if (p.isSprinting) {
      moveSpeed *= 1.52;
      p.stamina = Math.max(0, p.stamina - 22 * dt);
      stateLabel = 'SPRINTING';
    } else {
      p.stamina = Math.min(p.maxStamina, p.stamina + 26 * dt);
      if (p.isAds) {
        moveSpeed *= 0.65;
        stateLabel = 'AIMING (ADS)';
      }
    }
    p.vel.x = moveInput.x * moveSpeed;
    p.vel.z = moveInput.z * moveSpeed;
  }

  if (!p.onGround && !p.airSlideBoost) {
    stateLabel = 'AIRBORNE';
  }
  if (stateLabel !== hudCache.moveState) {
    hudCache.moveState = stateLabel;
    HUD.moveState.textContent = stateLabel;
  }
  const speedLinesOpacity = (p.isSliding || p.isSprinting || p.airSlideBoost) ? '1' : '0';
  if (speedLinesOpacity !== hudCache.speedLines) {
    hudCache.speedLines = speedLinesOpacity;
    HUD.speedLines.style.opacity = speedLinesOpacity;
  }

  // Jump (jumping during a slide carries momentum into a high-speed slide-jump)
  if (actionHeld('jump') && p.onGround) {
    if (p.isSliding) {
      p.vel.y = 14.0;
      const boostSpeed = 22.5 * p.moveSpeedMult;
      p.vel.x = p.slideDir.x * boostSpeed;
      p.vel.z = p.slideDir.z * boostSpeed;
      p.airSlideBoost = true;
      p.isSliding = false;
    } else {
      p.vel.y = 13.5;
      p.airSlideBoost = false;
    }
    p.onGround = false;
  }

  // Gravity
  const wasOnGround = p.onGround;
  const fallSpeed = -p.vel.y;
  p.vel.y -= 30.0 * dt;

  // Apply Horizontal Movement (use actual feetY so sliding on top of platforms doesn't eject the player)
  let feetY = p.pos.y - p.currentEyeHeight;
  p.pos.x += p.vel.x * dt;
  p.pos.z += p.vel.z * dt;
  resolveHorizontalCollisions(p.pos, p.radius, feetY);

  // Apply Vertical Movement on feetY first, then smoothly adjust eye height
  // (keeps feet grounded when crouching/sliding instead of falsely going airborne)
  feetY += p.vel.y * dt;
  const groundH = getGroundHeightAt(p.pos.x, p.pos.z, feetY);

  if (feetY <= groundH) {
    feetY = groundH;
    p.vel.y = 0;
    p.onGround = true;
    p.airSlideBoost = false;
    if (!wasOnGround && fallSpeed > 8.5) {
      sfx.playLand(fallSpeed);
    }
  } else {
    p.onGround = false;
  }

  const targetEyeH = p.isSliding ? 1.15 : p.eyeHeight;
  p.currentEyeHeight += (targetEyeH - p.currentEyeHeight) * Math.min(1, dt * 14);
  p.pos.y = feetY + p.currentEyeHeight;

  // Footstep SFX cadence when walking or sprinting on the ground
  if (p.onGround && !p.isSliding && moveInput.lengthSq() > 0) {
    p.stepTimer -= dt;
    if (p.stepTimer <= 0) {
      sfx.playFootstep(p.isSprinting, p.stepAlt);
      p.stepAlt = !p.stepAlt;
      const baseStep = p.isSprinting ? 0.29 : (p.isAds ? 0.54 : 0.42);
      p.stepTimer = baseStep / Math.sqrt(p.moveSpeedMult);
    }
  } else {
    p.stepTimer = Math.min(p.stepTimer, 0.08);
  }

  // Jump Pads check
  for (const pad of jumpPads) {
    pad.ring.rotation.z += dt * 2.5;
    const dist = Math.hypot(p.pos.x - pad.x, p.pos.z - pad.z);
    // vel.y <= 0: don't relaunch (and replay the sound) on the frames right after a launch
    if (dist < pad.radius && feetY < 1.2 && p.vel.y <= 0) {
      p.vel.y = 23.5;
      p.onGround = false;
      sfx.playJumpPad();
    }
  }

  // Health Pickups check (requires matching vertical range relative to the pickup's platform height)
  for (let i = pickups.length - 1; i >= 0; i--) {
    const pk = pickups[i];
    pk.bobPhase += dt * 3.5;
    pk.mesh.position.y = pk.baseY + Math.sin(pk.bobPhase) * 0.25;
    pk.mesh.rotation.y += dt * 2.2;

    if (Math.hypot(p.pos.x - pk.x, p.pos.z - pk.z) < 2.0 && feetY < pk.baseY + 1.2 && p.pos.y > pk.baseY - 0.8) {
      if (p.hp < p.maxHp) {
        healPlayer(35);
        sfx.playBuy();
        removeAndDispose(pk.mesh);
        pickups.splice(i, 1);
      }
    }
  }

  // Smooth Camera FOV & Recoil Recovery
  p.recoilOffset = Math.max(0, p.recoilOffset - dt * 0.28);
  const w = getCurrentWeapon();
  const targetFov = p.isAds ? w.adsFov : ((p.isSliding || p.airSlideBoost) ? 88 : (p.isSprinting ? 82 : 75));
  if (Math.abs(targetFov - camera.fov) > 0.01) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 14);
    camera.updateProjectionMatrix();
  }

  // Screen Shake decay
  let shakeX = 0, shakeY = 0;
  if (game.shakeIntensity > 0) {
    shakeX = (Math.random() - 0.5) * game.shakeIntensity * game.shakeStrength;
    shakeY = (Math.random() - 0.5) * game.shakeIntensity * game.shakeStrength;
    game.shakeIntensity = Math.max(0, game.shakeIntensity - dt * 1.4);
  }

  // Update Camera Transform (clamp pitch + recoil to prevent camera flip)
  const maxCamPitch = Math.PI / 2 - 0.02;
  camera.position.set(p.pos.x + shakeX, p.pos.y + shakeY, p.pos.z);
  const pitch = Math.max(-maxCamPitch, Math.min(maxCamPitch, p.pitch + p.recoilOffset));
  // Clear the roll inherited from the title camera's orbit.
  camera.rotation.set(pitch, p.yaw, 0, 'YXZ');

  // Viewmodel Bobbing & ADS positioning
  const nowMs = performance.now();
  const moving = moveInput.lengthSq() > 0 && p.onGround && !p.isSliding;
  const bob = moving ? Math.sin(nowMs * (p.isSprinting ? 0.015 : 0.01)) * 0.015 : 0;
  const bobX = moving ? Math.cos(nowMs * (p.isSprinting ? 0.0075 : 0.005)) * 0.01 : 0;

  // Reload dip (0 -> 1 -> 0 over the reload)
  let reloadCurve = 0;
  if (p.isReloading) {
    const total = w.reloadTime / p.reloadSpeedMult;
    const prog = Math.max(0, Math.min(1, 1 - p.reloadTimer / total));
    reloadCurve = Math.sin(prog * Math.PI);
  }
  vmState.switchT = Math.max(0, vmState.switchT - dt * 4.5);
  const sw = vmState.switchT * vmState.switchT;
  const sprintPose = p.isSprinting && !p.isAds ? 1 : 0;

  const targetWx = (p.isAds ? 0 : 0.28) + bobX - sprintPose * 0.04;
  const targetWy = (p.isAds ? -0.155 : -0.24) - reloadCurve * 0.07 - sw * 0.3 - sprintPose * 0.04;

  weaponGroup.position.x += (targetWx - weaponGroup.position.x) * Math.min(1, dt * 14);
  weaponGroup.position.y += (targetWy + bob - weaponGroup.position.y) * Math.min(1, dt * 14);
  weaponGroup.position.z += (-0.45 - weaponGroup.position.z) * Math.min(1, dt * 14);

  // Sway: the gun lags slightly behind mouse movement
  let dYaw = p.yaw - vmState.prevYaw;
  if (dYaw > Math.PI) dYaw -= Math.PI * 2;
  if (dYaw < -Math.PI) dYaw += Math.PI * 2;
  const dPitch = p.pitch - vmState.prevPitch;
  vmState.prevYaw = p.yaw;
  vmState.prevPitch = p.pitch;
  const swayK = p.isAds ? 0.3 : 1;
  const tSwayY = Math.max(-0.12, Math.min(0.12, dYaw * 3.2 * swayK));
  const tSwayX = Math.max(-0.1, Math.min(0.1, dPitch * 3.2 * swayK));
  vmState.swayY += (tSwayY - vmState.swayY) * Math.min(1, dt * 10);
  vmState.swayX += (tSwayX - vmState.swayX) * Math.min(1, dt * 10);

  vmState.kick = Math.max(0, vmState.kick - dt * (w.meleeRange ? 4.5 : 9));
  const swing = w.meleeRange ? Math.sin(vmState.kick * Math.PI) : 0;
  weaponGroup.rotation.x = vmState.swayX + vmState.kick * 0.06 - reloadCurve * 0.55 - sw * 0.6 - sprintPose * 0.12;
  weaponGroup.rotation.y = vmState.swayY + sprintPose * 0.5 + swing * 0.6;
  weaponGroup.rotation.z = reloadCurve * 0.45 + sprintPose * 0.25 + vmState.swayY * 0.6 + swing * 0.9;

  // Accent glow flash on fire + on-gun ammo readout
  const vmGrp = weaponMeshes[p.currentWeaponIdx];
  if (vmGrp && vmGrp.userData.accentMat) {
    vmState.glow = Math.max(0, vmState.glow - dt * 6);
    vmGrp.userData.accentMat.color.copy(vmGrp.userData.accentBase).lerp(_vmWhite, vmState.glow * 0.65 * game.flashStrength);
    if (vmGrp.userData.lastAmmo !== w.ammo) {
      vmGrp.userData.lastAmmo = w.ammo;
      drawGunAmmo(vmGrp, w.ammo, w.maxAmmo);
    }
  }

  // Update Stamina Bar
  const stamPct = Math.round((p.stamina / p.maxStamina) * 100);
  if (stamPct !== hudCache.stamPct) {
    hudCache.stamPct = stamPct;
    HUD.staminaBar.style.width = `${stamPct}%`;
    HUD.staminaText.textContent = `${stamPct}%`;
  }
}

const _vmWhite = new THREE.Color(0xffffff);

// ==================== ENEMY OBSTACLE AVOIDANCE ====================
// Obstacles are axis-aligned boxes, so instead of full pathfinding an enemy whose straight line
// to the player is blocked walks to the cheapest reachable corner of that box, then the next one.

// 2D segment (a -> b) vs box test. Returns the entry parameter t in [0, 1], or -1 when it misses.
function segmentHitsBox(ax, az, bx, bz, minX, maxX, minZ, maxZ) {
  let tMin = 0, tMax = 1;
  const axes = [[ax, bx - ax, minX, maxX], [az, bz - az, minZ, maxZ]];
  for (const [start, delta, lo, hi] of axes) {
    if (Math.abs(delta) < 1e-6) {
      if (start < lo || start > hi) return -1;
    } else {
      let t1 = (lo - start) / delta;
      let t2 = (hi - start) / delta;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return -1;
    }
  }
  return tMin;
}

// 3D version returning entry t in [0, 1], or -1 on miss (obstacles span y = 0..maxY)
function segmentHitsBox3DT(a, b, ob) {
  let tMin = 0, tMax = 1;
  const axes = [[a.x, b.x - a.x, ob.minX, ob.maxX], [a.y, b.y - a.y, 0, ob.maxY], [a.z, b.z - a.z, ob.minZ, ob.maxZ]];
  for (const [start, delta, lo, hi] of axes) {
    if (Math.abs(delta) < 1e-6) {
      if (start < lo || start > hi) return -1;
    } else {
      let t1 = (lo - start) / delta;
      let t2 = (hi - start) / delta;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return -1;
    }
  }
  return tMin;
}

function segmentHitsBox3D(a, b, ob) {
  return segmentHitsBox3DT(a, b, ob) >= 0;
}

function hasLineOfSight(a, b) {
  return !obstacles.some(ob => segmentHitsBox3D(a, b, ob));
}

const AVOID_CLEARANCE = 0.1;      // extra gap when testing if the straight line is blocked
const AVOID_CORNER_OFFSET = 0.7;  // how far outside the box corner waypoints sit
const AVOID_REACHED_DIST = 0.6;

function getAvoidCorners(ob, radius) {
  const m = radius + AVOID_CORNER_OFFSET;
  return [
    [ob.minX - m, ob.minZ - m],
    [ob.maxX + m, ob.minZ - m],
    [ob.maxX + m, ob.maxZ + m],
    [ob.minX - m, ob.maxZ + m]
  ];
}

function pickAvoidCorner(ob, corners, x, z, tx, tz, excludeIdx) {
  let best = -1, bestCost = Infinity;
  corners.forEach(([cx, cz], idx) => {
    if (idx === excludeIdx) return;
    // Corners on the far side would mean walking through the box itself
    if (segmentHitsBox(x, z, cx, cz, ob.minX, ob.maxX, ob.minZ, ob.maxZ) >= 0) return;
    const cost = Math.hypot(cx - x, cz - z) + Math.hypot(tx - cx, tz - cz);
    if (cost < bestCost) {
      bestCost = cost;
      best = idx;
    }
  });
  return best;
}

function getEnemyMoveDir(e, tx, tz, dirX, dirZ) {
  const pos = e.group.position;
  const ex = e.radius + AVOID_CLEARANCE;

  // Nearest obstacle crossing the straight line to the player
  const entityFeetY = e.hovers ? e.baseY : pos.y;
  let blocker = null, blockerT = Infinity;
  for (const ob of obstacles) {
    // Already above this obstacle: no need to route around it
    if (entityFeetY >= ob.maxY - 0.25) continue;
    // Player standing on top of this obstacle: nothing to route around
    if (tx > ob.minX - ex && tx < ob.maxX + ex && tz > ob.minZ - ex && tz < ob.maxZ + ex) continue;
    const t = segmentHitsBox(pos.x, pos.z, tx, tz, ob.minX - ex, ob.maxX + ex, ob.minZ - ex, ob.maxZ + ex);
    if (t >= 0 && t < blockerT) {
      blockerT = t;
      blocker = ob;
    }
  }

  if (!blocker) {
    e.avoidOb = null;
    return [dirX, dirZ];
  }

  const corners = getAvoidCorners(blocker, e.radius);
  // Keep the chosen corner while the same obstacle blocks, so enemies don't jitter between sides
  if (e.avoidOb !== blocker) {
    e.avoidOb = blocker;
    e.avoidCorner = pickAvoidCorner(blocker, corners, pos.x, pos.z, tx, tz, -1);
  } else if (e.avoidCorner >= 0) {
    const [cx, cz] = corners[e.avoidCorner];
    if (Math.hypot(cx - pos.x, cz - pos.z) < AVOID_REACHED_DIST) {
      // Reached this corner but still blocked: continue to the next corner around the box
      e.avoidCorner = pickAvoidCorner(blocker, corners, pos.x, pos.z, tx, tz, e.avoidCorner);
    } else if (segmentHitsBox(pos.x, pos.z, cx, cz, blocker.minX, blocker.maxX, blocker.minZ, blocker.maxZ) >= 0) {
      // Knocked to the other side (e.g. by an explosion): the corner is now behind the box
      e.avoidCorner = pickAvoidCorner(blocker, corners, pos.x, pos.z, tx, tz, -1);
    }
  } else {
    e.avoidCorner = pickAvoidCorner(blocker, corners, pos.x, pos.z, tx, tz, -1);
  }

  if (e.avoidCorner < 0) return [dirX, dirZ];
  const [cx, cz] = corners[e.avoidCorner];
  const len = Math.hypot(cx - pos.x, cz - pos.z) || 1;
  return [(cx - pos.x) / len, (cz - pos.z) / len];
}

function updateEnemiesAndProjectiles(dt) {
  const p = game.player;
  const mpActive = typeof mp !== 'undefined' && mp.active;
  const skipSpawner = game.inShootingRange || (mpActive && (mp.isPvP() || mp.isGuest() || mp.mode === 'event_boss'));
  const skipAI = mpActive && (mp.isPvP() || mp.isGuest());

  // Wave Spawner (Solo & Co-op Host)
  if (!skipSpawner) {
    if (!game.intermission && game.enemiesRemainingToSpawn > 0) {
      game.spawnTimer -= dt;
      if (game.spawnTimer <= 0 && enemies.length < 18) {
        // Spread contracted elites across the wave; probability reaches 1 so all of them always appear
        const c = game.contract;
        const spawnElite = c.active && c.elitesToSpawn > 0 &&
          Math.random() < c.elitesToSpawn / game.enemiesRemainingToSpawn;
        if (spawnElite) c.elitesToSpawn--;
        spawnEnemy(null, spawnElite);
        game.enemiesRemainingToSpawn--;
        game.spawnTimer = Math.max(0.45, 1.6 - game.wave * 0.08);
        updateTopHUD();
      }
    } else if (game.intermission) {
      game.intermissionTimer -= dt;
      const interText = `NEXT WAVE IN: ${Math.max(0, game.intermissionTimer).toFixed(1)}s`;
      if (interText !== hudCache.intermissionText) {
        hudCache.intermissionText = interText;
        HUD.intermissionTimer.textContent = interText;
      }
      if (game.intermissionTimer <= 0) {
        if (game.inShop) closeShop();
        startWave(game.wave + 1);
      }
    }
  }

  // Update Enemies
  const playerFeetY = p.pos.y - p.currentEyeHeight;
  if (!skipAI) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const pos = e.group.position;
      if (game.inShootingRange || e.isShieldNode) {
        e.hpBg.lookAt(camera.position);
        continue;
      }
      const tgt = (mpActive && mp.isHost)
        ? mp.getNearestAlivePlayer(pos)
        : { id: 'local', pos: p.pos, feetY: playerFeetY };
      const tPos = tgt.pos;
      const tFeetY = tgt.feetY;

      _eAimPos.set(tPos.x, tPos.y - 0.4, tPos.z);
      const dx = tPos.x - pos.x;
      const dz = tPos.z - pos.z;
      const dist = Math.hypot(dx, dz);

      // Face target
      e.group.rotation.y = Math.atan2(dx, dz);
      e.hpBg.lookAt(camera.position);
      if (e.auraRing) e.auraRing.rotation.z += dt * (1.2 + (e.bossPhase - 1) * 1.1);

      // Event Raid Boss 3-Phase transitions & special abilities
      if (e.isRaidBoss) {
        const hpRatio = e.hp / e.maxHp;
        if (e.bossPhase === 1 && hpRatio <= 0.66) {
          e.bossPhase = 2;
          e.speed *= 1.18;
          e.color = 0xff5500;
          e.shellMat.emissive.setHex(0xff5500);
          e.headMat.emissive.setHex(0xffdd44);
          if (e.auraRing) e.auraRing.material.color.setHex(0xff4400);
          const msg = 'PHASE 2 // OVERDRIVE BARRAGE!';
          showAnnouncement(msg);
          spawnShieldPylons(e, 3);
          sfx.playExplosion();
          game.shakeIntensity = Math.min(0.6, game.shakeIntensity + 0.35);
          spawnHealthPickup(22, 22);
          spawnHealthPickup(-22, -22);
          if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg, 2);
          updateBossHUD();
        } else if (e.bossPhase === 2 && hpRatio <= 0.33) {
          e.bossPhase = 3;
          e.speed *= 1.15;
          e.color = 0xff0044;
          e.shellMat.emissive.setHex(0xff0044);
          e.headMat.emissive.setHex(0xffffff);
          if (e.auraRing) e.auraRing.material.color.setHex(0xff0055);
          const msg = 'FINAL PHASE // APOCALYPSE CORE!';
          showAnnouncement(msg);
          spawnShieldPylons(e, 4);
          sfx.playExplosion();
          game.shakeIntensity = Math.min(0.6, game.shakeIntensity + 0.45);
          spawnHealthPickup(-22, 22);
          if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg, 3);
          updateBossHUD();
        }

        // Enrage timer: the longer the fight drags on, the deadlier it gets
        e.raidTimer = (e.raidTimer || 0) + dt;
        if (!e.enrageWarned && e.raidTimer >= RAID_ENRAGE_TIME - 60) {
          e.enrageWarned = true;
          const msg = 'WARNING // あと60秒で APEX OVERLORD が暴走（ENRAGE）します';
          showAnnouncement(msg);
          if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg);
        }
        if (!e.enraged && e.raidTimer >= RAID_ENRAGE_TIME) {
          e.enraged = true;
          e.damage = Math.round(e.damage * 1.5);
          e.speed *= 1.2;
          const msg = 'ENRAGE // APEX OVERLORD 暴走！攻撃力・攻撃頻度が大幅上昇';
          showAnnouncement(msg);
          sfx.playExplosion();
          game.shakeIntensity = Math.min(0.6, game.shakeIntensity + 0.4);
          if (mpActive && mp.isHost) mp.broadcastAnnouncement(msg);
        }
        const rage = e.enraged ? 0.7 : 1; // cooldown multiplier

        // Phase 3: shield re-deploys periodically after being broken
        if (e.bossPhase === 3 && !e.shielded) {
          e.shieldRecharge = (e.shieldRecharge === undefined ? RAID_SHIELD_RECHARGE : e.shieldRecharge) - dt;
          if (e.shieldRecharge <= 0) {
            e.shieldRecharge = RAID_SHIELD_RECHARGE;
            spawnShieldPylons(e, 3);
          }
        }

        // Summon Elite escorts periodically
        e.summonCooldown -= dt;
        if (e.summonCooldown <= 0 && enemies.length < 9) {
          e.summonCooldown = (e.bossPhase === 3 ? 8.0 : (e.bossPhase === 2 ? 10.0 : 12.0)) * rage;
          spawnEnemy('runner', true);
          if (e.bossPhase >= 2) spawnEnemy(Math.random() < 0.5 ? 'shooter' : 'grunt', true);
          if (e.bossPhase === 3) spawnEnemy('tank', true);
        }

        // Ground Slam: telegraphed shockwave around the boss when anyone gets close
        e.slamCooldown = (e.slamCooldown === undefined ? 4 : e.slamCooldown) - dt;
        if (e.slamCooldown <= 0) {
          const near = ((mpActive && mp.isHost) ? mp.getAllAliveTargets() : [{ pos: p.pos }])
            .some(tObj => Math.hypot(tObj.pos.x - pos.x, tObj.pos.z - pos.z) < RAID_SLAM_RADIUS + 1);
          if (near) {
            e.slamCooldown = (e.bossPhase === 3 ? 4.5 : 7.0) * rage;
            spawnMeteorStrike(pos.x, pos.z, RAID_SLAM_RADIUS, e.bossPhase === 3 ? 60 : 45);
          }
        }

        // 360-degree Radial Plasma Nova (Phase 2+; Phase 3 fires a second, offset slower ring)
        if (e.bossPhase >= 2) {
          e.novaCooldown -= dt;
          if (e.novaCooldown <= 0) {
            e.novaCooldown = (e.bossPhase === 3 ? 4.0 : 6.0) * rage;
            const ringCount = e.bossPhase === 3 ? 22 : 16;
            const muzzleY = pos.y + e.muzzleY;
            _eFireMuzzle.set(pos.x, muzzleY, pos.z);
            sfx.playCharge(true);
            const waves = e.bossPhase === 3 ? 2 : 1;
            for (let wv = 0; wv < waves; wv++) {
              const offset = wv === 0 ? 0 : Math.PI / ringCount;
              const speed = wv === 0 ? 24 : 16;
              for (let k = 0; k < ringCount; k++) {
                const ang = (k / ringCount) * Math.PI * 2 + offset;
                _eSpreadTarget.set(pos.x + Math.cos(ang) * 20, Math.max(1.2, tPos.y - 0.5), pos.z + Math.sin(ang) * 20);
                spawnEnemyProjectile(_eFireMuzzle, _eSpreadTarget, Math.round(e.damage * 0.72), e.bossPhase === 3 ? 0xff0055 : 0xff7700, speed);
              }
            }
          }
        }

        // Telegraphed Orbital Meteor Strikes around alive players (Phase 1 lighter, ramps up)
        {
          e.meteorCooldown -= dt;
          if (e.meteorCooldown <= 0) {
            e.meteorCooldown = (e.bossPhase === 3 ? 3.0 : (e.bossPhase === 2 ? 5.0 : 8.0)) * rage;
            const targets = (mpActive && mp.isHost) ? mp.getAllAliveTargets() : [{ pos: p.pos }];
            const strikesPerTarget = e.bossPhase === 3 ? 3 : (e.bossPhase === 2 ? 2 : 1);
            targets.forEach(tObj => {
              for (let sIdx = 0; sIdx < strikesPerTarget; sIdx++) {
                const ox = sIdx === 0 ? 0 : (Math.random() - 0.5) * 11;
                const oz = sIdx === 0 ? 0 : (Math.random() - 0.5) * 11;
                const mx = Math.max(-(ARENA_HALF - 5), Math.min(ARENA_HALF - 5, tObj.pos.x + ox));
                const mz = Math.max(-(ARENA_HALF - 5), Math.min(ARENA_HALF - 5, tObj.pos.z + oz));
                spawnMeteorStrike(mx, mz, e.bossPhase === 3 ? 7.2 : 6.2, e.bossPhase === 3 ? 48 : 38);
              }
            });
          }
        }
      }

      e.strafeTimer -= dt;
      if (e.strafeTimer <= 0) {
        e.strafeDir *= -1;
        e.strafeTimer = 1.2 + Math.random() * 1.5;
      }
      if (e.jumpCooldown > 0) e.jumpCooldown -= dt;

      const dirX = dx / (dist || 1);
      const dirZ = dz / (dist || 1);

      // Ranged enemies only shoot with a clear line; without one they move in to find an angle
      let hasLos = true;
      if (e.ranged) {
        _eMuzzlePos.set(pos.x, pos.y + (e.isBoss ? 2.8 : 1.6), pos.z);
        hasLos = hasLineOfSight(_eMuzzlePos, _eAimPos);
      }

      // Move toward target (ranged enemies keep moderate distance and strafe)
      const moveScale = e.chargeTimer > 0 ? 0.35 : 1.0;
      if (!e.ranged || dist > 18 || !hasLos) {
        // Head for a corner of the blocking obstacle instead of pushing straight into it
        const [moveX, moveZ] = getEnemyMoveDir(e, tPos.x, tPos.z, dirX, dirZ);
        pos.x += moveX * e.speed * moveScale * dt;
        pos.z += moveZ * e.speed * moveScale * dt;
      } else if (e.ranged && dist < 11) {
        pos.x -= dirX * e.speed * 0.6 * moveScale * dt;
        pos.z -= dirZ * e.speed * 0.6 * moveScale * dt;
      } else {
        // Strafe sideways
        pos.x += -dirZ * e.strafeDir * e.speed * 0.7 * moveScale * dt;
        pos.z += dirX * e.strafeDir * e.speed * 0.7 * moveScale * dt;
      }

      // Vertical pursuit (anti-high-ground cheese) & animation
      e.walkPhase += dt * e.speed * 1.15;
      if (e.hovers) {
        // Blitz Drones ascend/descend to match players camping on elevated platforms (never dipping into platforms below)
        const floorBelow = getGroundHeightAt(pos.x, pos.z, e.baseY);
        const targetAlt = Math.max(floorBelow, dist < 30 ? Math.max(0, tFeetY) : 0);
        e.baseY += (targetAlt - e.baseY) * Math.min(1, dt * 3.5);
        pos.y = e.baseY + Math.sin(e.walkPhase * 0.7) * 0.18;
      } else {
        // Ground melee bots leap up onto platforms when the player is perched above them
        const enemyGroundH = getGroundHeightAt(pos.x, pos.z, pos.y);
        const onEnemyGround = pos.y <= enemyGroundH + 0.05 && e.velY <= 0;
        if (!e.ranged && onEnemyGround && tFeetY > pos.y + 1.0 && dist < 12 && e.jumpCooldown <= 0) {
          e.velY = 16.5;
          e.jumpCooldown = 2.4;
        }
        e.velY -= 30.0 * dt;
        pos.y += e.velY * dt;
        const newGroundH = getGroundHeightAt(pos.x, pos.z, pos.y);
        if (pos.y <= newGroundH) {
          pos.y = newGroundH;
          e.velY = 0;
        }
        if (e.robot) {
          // Heavy mech stride: swing legs/arms, slight body bob
          const stride = Math.sin(e.walkPhase * 0.5);
          e.robot.legs[0].rotation.x = stride * 0.32;
          e.robot.legs[1].rotation.x = -stride * 0.32;
          e.robot.arms[0].rotation.x = -stride * 0.18;
          e.robot.arms[1].rotation.x = stride * 0.18;
          e.bodyGroup.position.y = Math.abs(stride) * 0.12;
        } else {
          const hop = pos.y <= newGroundH + 0.05 ? Math.abs(Math.sin(e.walkPhase * 0.5)) : 0.6;
          const squash = 1 - hop; // 1 right at landing
          e.bodyGroup.position.y = hop * 0.22;
          e.bodyGroup.scale.set(1 + squash * 0.07, 1 - squash * 0.1, 1 + squash * 0.07);
        }
      }

      // Separate overlapping enemies so they don't stack into one mesh
      for (let j = i + 1; j < enemies.length; j++) {
        const other = enemies[j];
        const ox = pos.x - other.group.position.x;
        const oz = pos.z - other.group.position.z;
        const minSep = e.radius + other.radius;
        const dSq = ox * ox + oz * oz;
        if (dSq < minSep * minSep && dSq > 0.0001 && Math.abs(pos.y - other.group.position.y) < 1.8) {
          const dSep = Math.sqrt(dSq);
          const push = (minSep - dSep) * 0.5;
          pos.x += (ox / dSep) * push;
          pos.z += (oz / dSep) * push;
          other.group.position.x -= (ox / dSep) * push;
          other.group.position.z -= (oz / dSep) * push;
        }
      }

      resolveHorizontalCollisions(pos, e.radius, e.hovers ? e.baseY : pos.y);

      // Enemy Attacks (with telegraph charge for ranged enemies)
      e.attackCooldown -= dt;
      const inMeleeVerticalRange = tFeetY < pos.y + e.height + 0.4 && tPos.y > pos.y - 0.3;

      if (e.chargeTimer > 0) {
        e.chargeTimer -= dt;
        const chargePct = 1 - Math.max(0, e.chargeTimer / e.chargeDuration);
        e.shellMat.emissiveIntensity = e.baseGlow * (1.2 + chargePct * 2.2);
        e.headMat.emissiveIntensity = e.baseGlow * (1.6 + chargePct * 2.4);
        if (e.chargeMesh) {
          e.chargeMesh.visible = true;
          const orbScale = 0.4 + chargePct * (e.isBoss ? 1.8 : 1.0);
          e.chargeMesh.scale.setScalar(orbScale);
        }
        if (e.chargeTimer <= 0) {
          if (e.chargeMesh) e.chargeMesh.visible = false;
          e.attackCooldown = e.isRaidBoss
            ? (e.bossPhase === 3 ? 0.95 : (e.bossPhase === 2 ? 1.2 : 1.4)) * (e.enraged ? 0.7 : 1)
            : (e.isBoss ? 1.55 : (2.1 + Math.random() * 0.8));
          _eFireMuzzle.set(pos.x, pos.y + e.muzzleY, pos.z);
          if (hasLineOfSight(_eFireMuzzle, _eAimPos)) {
            const boltSpeed = e.isRaidBoss ? (e.bossPhase === 3 ? 34 : 30) : 26;
            spawnEnemyProjectile(_eFireMuzzle, _eAimPos, e.damage, e.color, boltSpeed);
            // Boss fires 3-way (OMEGA TITAN) or 5/7-way (APEX OVERLORD) fan spread
            if (e.isBoss) {
              _eToPlayer.subVectors(_eAimPos, _eFireMuzzle);
              const pairs = e.isRaidBoss ? (e.bossPhase === 3 ? 3 : 2) : 1;
              const stepAngle = e.isRaidBoss ? 0.12 : 0.14;
              for (let pair = 1; pair <= pairs; pair++) {
                const ang = stepAngle * pair;
                _eSpreadTarget.copy(_eToPlayer).applyAxisAngle(_yAxis, ang).add(_eFireMuzzle);
                spawnEnemyProjectile(_eFireMuzzle, _eSpreadTarget, Math.round(e.damage * 0.75), 0xffdd00, boltSpeed);
                _eSpreadTarget.copy(_eToPlayer).applyAxisAngle(_yAxis, -ang).add(_eFireMuzzle);
                spawnEnemyProjectile(_eFireMuzzle, _eSpreadTarget, Math.round(e.damage * 0.75), 0xffdd00, boltSpeed);
              }
            }
          }
        }
      } else {
        const pulse = 0.8 + 0.25 * Math.sin(e.walkPhase * 0.6);
        e.shellMat.emissiveIntensity = e.baseGlow * 0.9 * pulse;
        e.headMat.emissiveIntensity = e.baseGlow * 1.45 * pulse;
        if (e.chargeMesh) e.chargeMesh.visible = false;

        if (dist < 2.5 + (e.isBoss ? 1.5 : 0) && inMeleeVerticalRange && e.attackCooldown <= 0) {
          if (tgt.id === 'local') {
            takePlayerDamage(e.damage, pos);
          } else if (mpActive && mp.isHost) {
            mp.onHostEnemyMeleeHit(tgt.id, e.damage, pos);
          }
          e.attackCooldown = 1.1;
        } else if (e.ranged && dist < (e.isRaidBoss ? 68 : 44) && hasLos && e.attackCooldown <= 0) {
          e.chargeTimer = e.chargeDuration;
          if (e.chargeMesh) e.chargeMesh.visible = true;
          sfx.playCharge(e.isBoss);
        }
      }
    }
  }

  // Update Telegraphed Orbital Meteor Strikes (Event Raid Boss)
  for (let i = meteorStrikes.length - 1; i >= 0; i--) {
    const ms = meteorStrikes[i];
    ms.timer -= dt;
    const progress = 1 - Math.max(0, ms.timer / ms.maxTimer);
    ms.fill.scale.setScalar(0.05 + progress * 0.95);
    if (ms.timer <= 0) {
      const impactPos = new THREE.Vector3(ms.x, ms.y + 0.4, ms.z);
      removeAndDispose(ms.mesh);
      meteorStrikes.splice(i, 1);
      // Visual explosion + damage to local player if caught in blast ring
      triggerExplosion(impactPos, ms.radius, ms.damage, 0xff2244, 1.0, { fromRemote: true, hostile: true });
    }
  }

  // Update Player Plasma Rockets (swept segment collision to prevent tunneling at high speed)
  const rocketWallLimit = ARENA_HALF - 1.0;
  for (let i = playerRockets.length - 1; i >= 0; i--) {
    const r = playerRockets[i];
    _ePrevPos.copy(r.mesh.position);
    r.mesh.position.addScaledVector(r.vel, dt);
    r.life -= dt;
    const rp = r.mesh.position;

    let bestT = Infinity;

    // 1) Check swept hit against enemy cylinders
    const segDx = rp.x - _ePrevPos.x;
    const segDy = rp.y - _ePrevPos.y;
    const segDz = rp.z - _ePrevPos.z;
    const segHorizLenSq = segDx * segDx + segDz * segDz;
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      const ep = e.group.position;
      const t = segHorizLenSq > 1e-6
        ? Math.max(0, Math.min(1, ((ep.x - _ePrevPos.x) * segDx + (ep.z - _ePrevPos.z) * segDz) / segHorizLenSq))
        : 0;
      const hx = _ePrevPos.x + segDx * t;
      const hy = _ePrevPos.y + segDy * t;
      const hz = _ePrevPos.z + segDz * t;
      if (
        Math.hypot(ep.x - hx, ep.z - hz) < e.radius + 0.45 &&
        hy >= ep.y - 0.25 &&
        hy <= ep.y + e.height + 0.35 &&
        t < bestT
      ) {
        bestT = t;
      }
    }

    // 1b) In PvP, also check swept hit against remote players
    if (mpActive && mp.isPvP()) {
      const hitT = mp.checkRocketHitRemote(_ePrevPos, rp, segDx, segDy, segDz, segHorizLenSq);
      if (hitT < bestT) bestT = hitT;
    }

    // 2) Floor hit
    if (rp.y <= 0.15) {
      const floorT = _ePrevPos.y > 0.15 ? (_ePrevPos.y - 0.15) / (_ePrevPos.y - rp.y) : 0;
      if (floorT < bestT) bestT = floorT;
    }

    // 3) Arena perimeter walls
    if (Math.abs(rp.x) >= rocketWallLimit && Math.abs(segDx) > 1e-6) {
      const boundX = Math.sign(rp.x) * rocketWallLimit;
      const wxT = Math.max(0, Math.min(1, (boundX - _ePrevPos.x) / segDx));
      if (wxT < bestT) bestT = wxT;
    }
    if (Math.abs(rp.z) >= rocketWallLimit && Math.abs(segDz) > 1e-6) {
      const boundZ = Math.sign(rp.z) * rocketWallLimit;
      const wzT = Math.max(0, Math.min(1, (boundZ - _ePrevPos.z) / segDz));
      if (wzT < bestT) bestT = wzT;
    }

    // 4) Interior obstacles
    for (let j = 0; j < obstacles.length; j++) {
      const obT = segmentHitsBox3DT(_ePrevPos, rp, obstacles[j]);
      if (obT >= 0 && obT < bestT) bestT = obT;
    }

    if (bestT <= 1) {
      const blastPos = new THREE.Vector3().lerpVectors(_ePrevPos, rp, bestT);
      // Step back slightly off surface so shockwave and explosion stay outside the block
      const invSpeed = r.speed > 0 ? 0.12 / r.speed : 0;
      blastPos.addScaledVector(r.vel, -invSpeed);
      removeAndDispose(r.mesh);
      playerRockets.splice(i, 1);
      if (!r.fromRemote) {
        triggerExplosion(blastPos, r.blastRadius, r.damage, r.color, 0);
      }
      continue;
    }

    if (r.life <= 0) {
      removeAndDispose(r.mesh);
      playerRockets.splice(i, 1);
      continue;
    }

    // Glowing plasma trail spark
    r.trailTimer -= dt;
    if (r.trailTimer <= 0) {
      r.trailTimer = 0.032;
      spawnHitParticles(rp, r.color, 1);
    }
  }

  // Update Thrown Plasma Grenades
  for (let i = grenades.length - 1; i >= 0; i--) {
    const g = grenades[i];
    g.vel.y -= 28.0 * dt;
    _ePrevPos.copy(g.mesh.position);
    g.mesh.position.addScaledVector(g.vel, dt);
    bounceGrenadeOffWalls(g, _ePrevPos);
    if (g.mesh.position.y < 0.25) {
      g.mesh.position.y = 0.25;
      g.vel.y = Math.abs(g.vel.y) * 0.45;
      g.vel.x *= 0.7;
      g.vel.z *= 0.7;
    }
    g.timer -= dt;

    // Tumble in the air, blink faster as the fuse runs out, leave a glowing trail
    const airborne = g.mesh.position.y > 0.3 || Math.abs(g.vel.y) > 0.5;
    const spinScale = airborne ? 1 : 0.25;
    g.mesh.rotation.x += g.spin.x * dt * spinScale;
    g.mesh.rotation.y += g.spin.y * dt * spinScale;
    g.mesh.rotation.z += g.spin.z * dt * spinScale;
    if (g.lightMat) {
      const fuse = 1 - Math.max(0, g.timer / g.maxTimer); // 0 -> 1
      const blinkHz = 3 + fuse * 14;
      const on = Math.sin((g.maxTimer - g.timer) * blinkHz * Math.PI * 2) > 0;
      g.lightMat.color.setHex(on ? 0xffffff : (fuse > 0.6 ? 0xff2200 : 0xff8800));
      g.haloMat.opacity = (on ? 0.38 : 0.16) + fuse * 0.2;
      g.halo.scale.setScalar(1 + fuse * 0.5 + (on ? 0.12 : 0));
    }
    g.trailTimer -= dt;
    if (airborne && g.trailTimer <= 0) {
      g.trailTimer = 0.05;
      spawnHitParticles(g.mesh.position, 0xffaa00, 1);
    }

    // Detonate early if hitting an enemy directly or when timer expires
    let hitEnemy = false;
    for (const e of enemies) {
      if (
        Math.hypot(e.group.position.x - g.mesh.position.x, e.group.position.z - g.mesh.position.z) < e.radius + 0.6 &&
        g.mesh.position.y < e.group.position.y + e.height + 0.3 &&
        g.mesh.position.y > e.group.position.y - 0.3
      ) {
        hitEnemy = true;
        break;
      }
    }
    if (hitEnemy || g.timer <= 0) {
      const blastPos = g.mesh.position.clone();
      removeAndDispose(g.mesh);
      grenades.splice(i, 1);
      if (!g.fromRemote) {
        triggerExplosion(blastPos, 11.0, 190, 0xffaa00, 0);
      }
    }
  }

  // Update Expanding 3D Shockwave Rings
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const sw = shockwaves[i];
    sw.life -= dt;
    const progress = 1 - Math.max(0, sw.life / sw.maxLife);
    if (sw.flash) {
      sw.mesh.scale.setScalar(0.5 + progress * sw.maxRadius * 0.4);
      sw.mat.opacity = (1 - progress) * (1 - progress) * 0.85 * game.flashStrength;
    } else {
      const currentScale = 1 + progress * sw.maxRadius;
      sw.mesh.scale.set(currentScale, currentScale, 1);
      sw.mat.opacity = (1 - progress) * 0.85;
    }
    if (sw.life <= 0) {
      removeAndDispose(sw.mesh);
      shockwaves.splice(i, 1);
    }
  }

  // Update Enemy Plasma Projectiles
  const projLimit = ARENA_HALF - 1.0;
  for (let i = enemyProjectiles.length - 1; i >= 0; i--) {
    const proj = enemyProjectiles[i];
    _ePrevPos.copy(proj.mesh.position);
    proj.mesh.position.addScaledVector(proj.vel, dt);
    proj.life -= dt;
    const mp = proj.mesh.position;

    // Check hit on player's body cylinder (feet to head)
    const horizDist = Math.hypot(mp.x - p.pos.x, mp.z - p.pos.z);
    if (horizDist < 0.95 && mp.y >= playerFeetY - 0.2 && mp.y <= p.pos.y + 0.35) {
      takePlayerDamage(proj.damage, proj.origin);
      removeAndDispose(proj.mesh);
      enemyProjectiles.splice(i, 1);
      continue;
    }

    // Check hit on floor, arena perimeter walls, or interior obstacles (swept segment to prevent tunneling)
    let hitWall = mp.y <= 0.15 || Math.abs(mp.x) >= projLimit || Math.abs(mp.z) >= projLimit;
    if (!hitWall) {
      for (const ob of obstacles) {
        if (segmentHitsBox3D(_ePrevPos, mp, ob)) {
          hitWall = true;
          break;
        }
      }
    }

    if (hitWall || proj.life <= 0) {
      removeAndDispose(proj.mesh);
      enemyProjectiles.splice(i, 1);
    }
  }

  // Update Bullet Tracers
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.life -= dt;
    t.mat.opacity = Math.max(0, t.life / t.maxLife);
    if (t.life <= 0) {
      removeAndDispose(t.line);
      tracers.splice(i, 1);
    }
  }

  // Update Hit Particles (returned to pool on expiry)
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    pt.vel.y -= 24 * dt;
    pt.mesh.position.addScaledVector(pt.vel, dt);
    pt.mesh.rotation.x += dt * 6;
    pt.mesh.rotation.y += dt * 6;
    pt.life -= dt;
    if (pt.life <= 0) {
      releaseParticle(pt);
      particles.splice(i, 1);
    }
  }
}

const GRENADE_RADIUS = 0.24;

function bounceGrenadeOffWalls(g, prevPos) {
  const pos = g.mesh.position;
  const r = GRENADE_RADIUS;

  // Arena perimeter walls
  const limit = ARENA_HALF - 1.0 - r;
  if (Math.abs(pos.x) > limit) {
    pos.x = Math.sign(pos.x) * limit;
    g.vel.x *= -0.5;
  }
  if (Math.abs(pos.z) > limit) {
    pos.z = Math.sign(pos.z) * limit;
    g.vel.z *= -0.5;
  }

  // Interior obstacles (axis-aligned boxes standing on the floor)
  for (const ob of obstacles) {
    const inside = pos.x > ob.minX - r && pos.x < ob.maxX + r &&
      pos.z > ob.minZ - r && pos.z < ob.maxZ + r &&
      pos.y < ob.maxY + r;
    if (!inside) continue;

    if (prevPos.y >= ob.maxY + r) {
      // Came from above: bounce on the top face
      pos.y = ob.maxY + r;
      g.vel.y = Math.abs(g.vel.y) * 0.45;
      g.vel.x *= 0.7;
      g.vel.z *= 0.7;
    } else {
      // Side hit: step back and reflect the axis that crossed the face
      const wasOutsideX = prevPos.x <= ob.minX - r || prevPos.x >= ob.maxX + r;
      const wasOutsideZ = prevPos.z <= ob.minZ - r || prevPos.z >= ob.maxZ + r;
      pos.x = prevPos.x;
      pos.z = prevPos.z;
      if (wasOutsideX) g.vel.x *= -0.5;
      if (wasOutsideZ) g.vel.z *= -0.5;
      if (!wasOutsideX && !wasOutsideZ) {
        g.vel.x *= -0.5;
        g.vel.z *= -0.5;
      }
    }
  }
}

function spawnEnemyProjectile(start, target, damage, color, speed = 26, fromRemote = false) {
  const mesh = new THREE.Mesh(ENEMY_PROJ_GEO, getParticleMaterial(color));
  mesh.position.copy(start);
  const dir = new THREE.Vector3().subVectors(target, start).normalize();
  scene.add(mesh);
  enemyProjectiles.push({
    mesh,
    origin: start.clone(),
    vel: dir.multiplyScalar(speed),
    damage,
    life: 3.8
  });
  if (!fromRemote && typeof mp !== 'undefined' && mp.active && mp.isHost) {
    mp.onHostEnemyProjectile(start, target, damage, color, speed);
  }
}

// ==================== MINIMAP / RADAR RENDERING ====================
const radarCanvas = document.getElementById('minimap');
const radarCtx = radarCanvas.getContext('2d');
const RADAR_RINGS = [26, 52, 76];

function drawMinimap() {
  const w = radarCanvas.width;
  const h = radarCanvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const scale = 1.35; // world units to radar pixels

  radarCtx.clearRect(0, 0, w, h);

  // Radar Rings
  radarCtx.strokeStyle = 'rgba(0, 240, 255, 0.2)';
  radarCtx.lineWidth = 1;
  for (let i = 0; i < RADAR_RINGS.length; i++) {
    radarCtx.beginPath();
    radarCtx.arc(cx, cy, RADAR_RINGS[i], 0, Math.PI * 2);
    radarCtx.stroke();
  }

  // Crosshair lines
  radarCtx.beginPath();
  radarCtx.moveTo(cx, 0); radarCtx.lineTo(cx, h);
  radarCtx.moveTo(0, cy); radarCtx.lineTo(w, cy);
  radarCtx.stroke();

  const p = game.player;
  const cosYaw = Math.cos(p.yaw);
  const sinYaw = Math.sin(p.yaw);

  // Draw Pickups (Green dots)
  radarCtx.fillStyle = '#00ff88';
  for (let i = 0; i < pickups.length; i++) {
    const pk = pickups[i];
    const dx = pk.x - p.pos.x;
    const dz = pk.z - p.pos.z;
    const rx = cx + (dx * cosYaw - dz * sinYaw) * scale;
    const rz = cy + (dx * sinYaw + dz * cosYaw) * scale;
    if (Math.hypot(rx - cx, rz - cy) < cx - 4) {
      radarCtx.beginPath();
      radarCtx.arc(rx, rz, 3, 0, Math.PI * 2);
      radarCtx.fill();
    }
  }

  // Draw Enemies (Red / Orange / Boss Magenta dots)
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dx = e.group.position.x - p.pos.x;
    const dz = e.group.position.z - p.pos.z;
    const rx = cx + (dx * cosYaw - dz * sinYaw) * scale;
    const rz = cy + (dx * sinYaw + dz * cosYaw) * scale;
    const dist = Math.hypot(rx - cx, rz - cy);
    const clampedX = dist > cx - 6 ? cx + ((rx - cx) / dist) * (cx - 6) : rx;
    const clampedY = dist > cy - 6 ? cy + ((rz - cy) / dist) * (cy - 6) : rz;

    radarCtx.fillStyle = e.isShieldNode ? '#66ccff' : (e.isBoss ? '#ffdd00' : (e.isElite ? '#ffc400' : (e.typeKey === 'tank' ? '#ff9900' : '#ff0055')));
    radarCtx.beginPath();
    radarCtx.arc(clampedX, clampedY, e.isBoss ? 6.5 : (e.typeKey === 'tank' ? 5 : 3.5), 0, Math.PI * 2);
    radarCtx.fill();
  }

  // Draw Remote Players on radar in Multiplayer
  if (typeof mp !== 'undefined' && mp.active) {
    mp.drawMinimapPlayers(radarCtx, cx, cy, scale, cosYaw, sinYaw);
  }

  // Draw Player Center Arrow
  radarCtx.fillStyle = '#00f0ff';
  radarCtx.beginPath();
  radarCtx.moveTo(cx, cy - 6);
  radarCtx.lineTo(cx - 5, cy + 5);
  radarCtx.lineTo(cx + 5, cy + 5);
  radarCtx.closePath();
  radarCtx.fill();
}

// ==================== HUD & SHOP UI ====================
function updateTopHUD() {
  HUD.waveNum.textContent = game.wave;
  HUD.enemiesLeft.textContent = enemies.length + game.enemiesRemainingToSpawn;
  HUD.scoreVal.textContent = game.score.toLocaleString();
  HUD.bestScoreVal.textContent = game.bestScore.toLocaleString();
  HUD.creditsVal.textContent = `¥${game.credits.toLocaleString()}`;
}

function updateHealthHUD() {
  const p = game.player;
  const hpPct = Math.max(0, Math.round((p.hp / p.maxHp) * 100));
  if (hpPct !== hudCache.hpPct) {
    hudCache.hpPct = hpPct;
    HUD.hpBar.style.width = `${hpPct}%`;
    HUD.hpBar.classList.toggle('low', hpPct <= 30);
  }
  const hpText = `${Math.ceil(p.hp)} / ${p.maxHp}`;
  if (hpText !== hudCache.hpText) {
    hudCache.hpText = hpText;
    HUD.hpText.textContent = hpText;
  }
}

function updateStatusTags() {
  const p = game.player;
  const c = game.contract;
  HUD.reviveTag.classList.toggle('hidden', p.reviveTokens <= 0 && p.invulnTimer <= 0);
  HUD.reviveTag.textContent = p.invulnTimer > 0 ? 'INVULNERABLE' : `REVIVE x${p.reviveTokens}`;

  HUD.contractTag.classList.toggle('hidden', !c.pending && !c.active);
  HUD.contractTag.textContent = c.active ? 'CONTRACT ACTIVE' : 'CONTRACT: NEXT WAVE';
}

function updateWeaponHUD() {
  const w = getCurrentWeapon();
  if (!w) return;
  HUD.weaponName.textContent = w.name;
  HUD.ammoDisplay.classList.toggle('hidden', !!w.meleeRange);
  HUD.ammoCurrent.textContent = w.ammo;
  HUD.ammoMax.textContent = w.maxAmmo;
}

function getUpgradeCost(key) {
  const u = game.upgrades[key];
  if (key === 'contract') return getContractDeposit();
  if (u.costMult) return Math.round(u.baseCost * Math.pow(u.costMult, u.level));
  return u.baseCost + u.level * u.costStep;
}

const SHOP_CATEGORIES = [
  { id: 'offense', title: '火力・武器強化', keys: ['dmg', 'firerate', 'overclock'] },
  { id: 'defense', title: '生存・機動強化', keys: ['maxhp', 'speed', 'regen'] },
  { id: 'tactical', title: '補給・戦術', keys: ['heal', 'revive', 'contract'] }
];
const SHOP_ORDER = SHOP_CATEGORIES.flatMap(cat => cat.keys);

const SHOP_META = {
  dmg: { icon: '', title: '高出力バレル', desc: '全武器とグレネードの攻撃力を強化' },
  firerate: { icon: '', title: '高速トリガー＆装填', desc: '連射速度・リロード・グレネード冷却を短縮' },
  overclock: { icon: '', title: 'オーバークロック', desc: '上限なしで全攻撃力を+4%（価格は毎回1.4倍）' },
  maxhp: { icon: '', title: 'ナノアーマー増設', desc: '最大HPを+30増やし、その場でHPを50回復' },
  speed: { icon: '', title: 'オーバードライブ脚部', desc: '歩行・ダッシュ・スライディング速度を強化' },
  regen: { icon: '', title: 'オートリペア回路', desc: '戦闘中もHPが自動で少しずつ回復する' },
  heal: { icon: '', title: '緊急メディキット', desc: 'HPを100%まで即座に全回復（購入ごとに値上がり）' },
  revive: { icon: '', title: '復活チップ', desc: '死亡時にHP50%で復活＆周囲を衝撃波で吹き飛ばす' },
  contract: { icon: '', title: 'ハイリスク契約', desc: '' }
};

function getShopItemState(key) {
  const u = game.upgrades[key];
  const meta = SHOP_META[key];
  const p = game.player;
  const cost = getUpgradeCost(key);
  const isMax = u.level >= u.max;
  let blocked = false;
  let statusText = isMax ? 'MAX' : `¥${cost.toLocaleString()}`;
  let desc = meta.desc;
  let levelText = u.max < 100 ? `Lv.${u.level}/${u.max}` : (u.showLevel ? `Lv.${u.level}` : '');
  let effectDelta = '';
  let extraClass = '';

  if (key === 'dmg') {
    const nextMult = getDamageMult(u.level + 1, game.upgrades.overclock.level);
    effectDelta = isMax ? `現在 x${p.dmgMult.toFixed(2)}` : `攻撃 x${p.dmgMult.toFixed(2)} → x${nextMult.toFixed(2)}`;
  } else if (key === 'firerate') {
    const nextRate = 1 + (u.level + 1) * 0.12;
    effectDelta = isMax ? `現在 x${p.fireRateMult.toFixed(2)}` : `速度 x${p.fireRateMult.toFixed(2)} → x${nextRate.toFixed(2)}`;
  } else if (key === 'overclock') {
    const nextMult = getDamageMult(game.upgrades.dmg.level, u.level + 1);
    effectDelta = `攻撃 x${p.dmgMult.toFixed(2)} → x${nextMult.toFixed(2)}`;
  } else if (key === 'maxhp') {
    effectDelta = isMax ? `最大HP ${p.maxHp}` : `最大HP ${p.maxHp} → ${p.maxHp + 30} (+回復50)`;
  } else if (key === 'speed') {
    const nextSpd = 1 + (u.level + 1) * 0.08;
    effectDelta = isMax ? `現在 x${p.moveSpeedMult.toFixed(2)}` : `移動 x${p.moveSpeedMult.toFixed(2)} → x${nextSpd.toFixed(2)}`;
  } else if (key === 'regen') {
    const curRegen = (p.hpRegenLevel * AUTO_REPAIR_HP_PER_LEVEL).toFixed(1);
    const nextRegen = ((u.level + 1) * AUTO_REPAIR_HP_PER_LEVEL).toFixed(1);
    effectDelta = isMax ? `毎秒 +${curRegen} HP` : `毎秒 +${curRegen} → +${nextRegen} HP`;
  } else if (key === 'heal') {
    blocked = p.hp >= p.maxHp;
    if (blocked) statusText = 'HP満タン';
    effectDelta = blocked ? `HP ${p.maxHp} / ${p.maxHp}` : `HP ${Math.ceil(p.hp)} → ${p.maxHp} (+${p.maxHp - Math.ceil(p.hp)})`;
  } else if (key === 'revive') {
    blocked = p.reviveTokens >= 1;
    if (blocked) statusText = '所持中';
    levelText = `所持 ${p.reviveTokens}/1`;
    effectDelta = blocked ? '復活チップ発動待機中' : '致死ダメージ時に1回自動復活';
  } else if (key === 'contract') {
    extraClass = ' risk';
    if (typeof mp !== 'undefined' && mp.active && (mp.isPvP() || mp.mode === 'event_boss')) {
      blocked = true;
      statusText = '通常ウェーブ専用';
      effectDelta = 'このモードでは利用不可';
      desc = 'Co-op 協力ウェーブ／ソロサバイバル専用のハイリスク契約です';
      levelText = '';
    } else {
      const nextWave = game.wave + 1;
      const eliteCount = getContractEliteCount(nextWave);
      const payout = Math.round(cost * CONTRACT_PAYOUT_MULT);
      effectDelta = `成功報酬 ¥${payout.toLocaleString()} (2.5倍) / エリート${eliteCount}体`;
      desc = `WAVE ${nextWave} に強化敵（HP${ELITE.hpMult}倍・報酬${ELITE.rewardMult}倍）を追加。死亡で保証金没収`;
      blocked = game.contract.pending || game.contract.active;
      if (game.contract.pending) statusText = '契約済み';
      else if (game.contract.active) statusText = '遂行中';
      levelText = '';
    }
  }

  const canBuy = !isMax && !blocked && game.credits >= cost;
  let stateClass = 'affordable';
  let shortDiff = 0;
  if (isMax) stateClass = 'maxed';
  else if (blocked) stateClass = 'blocked';
  else if (!canBuy) {
    stateClass = 'short';
    shortDiff = cost - game.credits;
  }

  return {
    u,
    meta,
    cost,
    canBuy,
    statusText,
    shortDiff,
    stateClass,
    desc,
    levelText,
    effectDelta,
    extraClass,
    pips: u.max < 100 ? { current: u.level, max: u.max } : null
  };
}

function updateShopStatusBar() {
  const p = game.player;
  const hpPct = Math.max(0, Math.round((p.hp / p.maxHp) * 100));
  document.getElementById('shop-credits').textContent = `¥${game.credits.toLocaleString()}`;
  document.getElementById('shop-subtitle').textContent = `WAVE ${game.wave} クリア // 次は WAVE ${game.wave + 1}（カードクリック or [1-9] で購入）`;
  document.getElementById('shop-hp-bar').style.width = `${hpPct}%`;
  document.getElementById('shop-hp-text').textContent = `${Math.ceil(p.hp)} / ${p.maxHp}`;
  document.querySelector('#shop-status-bar .hp-pill').classList.toggle('low', hpPct <= 35);
  document.getElementById('shop-stat-dmg').textContent = `x${p.dmgMult.toFixed(2)}`;
  document.getElementById('shop-stat-rate').textContent = `x${p.fireRateMult.toFixed(2)}`;
  document.getElementById('shop-stat-speed').textContent = `x${p.moveSpeedMult.toFixed(2)}`;
  document.getElementById('shop-stat-regen').textContent = `+${(p.hpRegenLevel * AUTO_REPAIR_HP_PER_LEVEL).toFixed(1)}/s`;
}

function renderShop(justBoughtKey = null) {
  updateShopStatusBar();
  const container = document.getElementById('shop-items');
  const prevScrollTop = container.scrollTop;
  container.innerHTML = '';

  let keyIndex = 1;
  SHOP_CATEGORIES.forEach(cat => {
    const section = document.createElement('div');
    section.className = `shop-section cat-${cat.id}`;

    const head = document.createElement('div');
    head.className = 'shop-section-head';
    head.textContent = cat.title;
    section.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'shop-grid';

    cat.keys.forEach(key => {
      const hotkey = keyIndex++;
      const state = getShopItemState(key);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `shop-item cat-${cat.id} ${state.stateClass}${state.extraClass}${justBoughtKey === key ? ' just-bought' : ''}`;
      btn.disabled = !state.canBuy;
      btn.dataset.upgrade = key;

      let pipsHtml = '';
      if (state.pips) {
        let pipItems = '';
        for (let i = 0; i < state.pips.max; i++) {
          pipItems += `<span class="shop-pip${i < state.pips.current ? ' filled' : ''}"></span>`;
        }
        pipsHtml = `<div class="shop-pips">${pipItems}</div>`;
      }

      const shortHtml = state.shortDiff > 0 ? `<span class="shop-short-diff">あと¥${state.shortDiff.toLocaleString()}</span>` : '';

      btn.innerHTML = `
        <div class="shop-item-top">
          <div class="shop-item-title-wrap">
            <span class="shop-key-badge">${hotkey}</span>
            <span class="shop-item-name">${state.meta.title}</span>
          </div>
          ${state.levelText ? `<span class="shop-item-lvl">${state.levelText}</span>` : ''}
        </div>
        <span class="shop-item-delta">${state.effectDelta}</span>
        <p class="shop-item-desc">${state.desc}</p>
        <div class="shop-item-bottom">
          ${pipsHtml}
          <span class="shop-price-pill">${state.statusText}${shortHtml}</span>
        </div>
      `;

      btn.addEventListener('click', (e) => {
        e.currentTarget.blur();
        buyUpgrade(key);
      });
      grid.appendChild(btn);
    });

    section.appendChild(grid);
    container.appendChild(section);
  });

  container.scrollTop = prevScrollTop;
}

function getDamageMult(damageLevel, overclockLevel) {
  return (game.cheatMode ? CHEAT_DAMAGE_MULT : 1) * (1 + damageLevel * 0.15) * (1 + overclockLevel * 0.04);
}

function recomputeDamageMult() {
  const up = game.upgrades;
  game.player.dmgMult = getDamageMult(up.dmg.level, up.overclock.level);
}

function buyUpgrade(key) {
  const u = game.upgrades[key];
  const { cost, canBuy } = getShopItemState(key);
  if (!canBuy) return;

  game.credits -= cost;
  u.level++;
  sfx.playBuy();

  const p = game.player;
  if (key === 'dmg' || key === 'overclock') {
    recomputeDamageMult();
  } else if (key === 'revive') {
    p.reviveTokens++;
  } else if (key === 'contract') {
    game.contract.pending = true;
    game.contract.deposit = cost;
  } else if (key === 'firerate') {
    p.fireRateMult = 1 + u.level * 0.12;
    p.reloadSpeedMult = 1 + u.level * 0.12;
  } else if (key === 'maxhp') {
    p.maxHp += 30;
    healPlayer(50);
  } else if (key === 'speed') {
    p.moveSpeedMult = 1 + u.level * 0.08;
  } else if (key === 'regen') {
    p.hpRegenLevel = u.level;
  } else if (key === 'heal') {
    healPlayer(p.maxHp);
  }

  updateTopHUD();
  updateHealthHUD();
  updateStatusTags();
  renderShop(key);
}

function toggleShop() {
  if (game.inShop) {
    closeShop();
  } else if (!game.intermission) {
    showAnnouncement('ショップはウェーブ間のインターミッション中のみ利用可能');
  } else {
    openShop();
  }
}

function openShop() {
  if (!game.intermission) return;
  game.inShop = true;
  mouseDownLeft = false;
  mouseDownRight = false;
  setAds(false);
  sfx.setBgmIntensity(false);
  if (document.pointerLockElement) document.exitPointerLock();
  renderShop();
  document.getElementById('next-wave-shop-btn').classList.toggle('hidden', !game.intermission);
  document.getElementById('shop-overlay').classList.remove('hidden');
}

function closeShop() {
  game.inShop = false;
  sfx.setBgmIntensity(!game.intermission);
  document.getElementById('shop-overlay').classList.add('hidden');
  requestLock();
}

// ==================== GAME INITIALIZATION & MENUS ====================
function clearTransientUI() {
  resetTouchInput();
  if (muzzleFlashTimeout) { clearTimeout(muzzleFlashTimeout); muzzleFlashTimeout = null; }
  if (hitmarkerTimeout) { clearTimeout(hitmarkerTimeout); hitmarkerTimeout = null; }
  if (announceTimeout) { clearTimeout(announceTimeout); announceTimeout = null; }
  if (damageOverlayTimeout) { clearTimeout(damageOverlayTimeout); damageOverlayTimeout = null; }
  if (healOverlayTimeout) { clearTimeout(healOverlayTimeout); healOverlayTimeout = null; }

  muzzleFlashMesh.visible = false;
  muzzleLight.intensity = 0;
  HUD.hitmarker.classList.add('hidden');
  HUD.announcement.classList.remove('show');
  HUD.damageOverlay.style.opacity = '0';
  HUD.healOverlay.style.opacity = '0';
  HUD.speedLines.style.opacity = '0';
  rangeGuideStep = -1;
  renderRangeGuide();
  HUD.damageNumbers.innerHTML = '';
  HUD.killFeed.innerHTML = '';
  damageIndicators.forEach(ind => ind.el.remove());
  damageIndicators.length = 0;
  resetHudCache();
}

function clearArenaObjects() {
  enemies.forEach(e => removeAndDispose(e.group));
  enemies.length = 0;
  enemyProjectiles.forEach(pr => removeAndDispose(pr.mesh));
  enemyProjectiles.length = 0;
  playerRockets.forEach(r => removeAndDispose(r.mesh));
  playerRockets.length = 0;
  pickups.forEach(pk => removeAndDispose(pk.mesh));
  pickups.length = 0;
  grenades.forEach(g => removeAndDispose(g.mesh));
  grenades.length = 0;
  shockwaves.forEach(sw => removeAndDispose(sw.mesh));
  shockwaves.length = 0;
  tracers.forEach(t => removeAndDispose(t.line));
  tracers.length = 0;
  meteorStrikes.forEach(ms => removeAndDispose(ms.mesh));
  meteorStrikes.length = 0;
  particles.forEach(pt => releaseParticle(pt));
  particles.length = 0;
}

// Leave the current run from the pause menu; the score still counts for the high-score list
function quitToTitle() {
  if (typeof mp !== 'undefined' && mp.active) {
    mp.disconnectAndReset();
  } else {
    recordCurrentRun();
  }
  sfx.stopBGM();
  clearArenaObjects();
  clearTransientUI();
  setAds(false);

  game.running = false;
  game.inShootingRange = false;
  game.cheatMode = false;
  game.paused = false;
  game.inShop = false;
  game.intermission = false;
  game.enemiesRemainingToSpawn = 0;
  updateBossHUD();

  document.getElementById('hud').classList.add('hidden');
  document.getElementById('shop-prompt').classList.add('hidden');
  document.getElementById('quit-btn').classList.add('hidden');
  document.getElementById('end-match-btn').classList.add('hidden');
  document.getElementById('multi-btn').classList.remove('hidden');
  document.getElementById('title-boss-btn').classList.remove('hidden');
  document.getElementById('start-btn').textContent = 'ソロで遊ぶ';
  document.getElementById('menu-overlay').classList.remove('is-paused');
  updateHomeProfile();
  document.getElementById('menu-overlay').classList.remove('hidden');
  document.getElementById('victory-overlay').classList.add('hidden');
  document.getElementById('multi-overlay').classList.add('hidden');
  renderRecords(document.getElementById('menu-records'), -1);
}

function resetAndStartGame({ skipWaveStart = false, shootingRange = false, cheatMode = false } = {}) {
  sfx.init();
  sfx.startBGM();
  sfx.setBgmIntensity(true);

  clearArenaObjects();
  clearTransientUI();
  document.getElementById('quit-btn').classList.add('hidden');
  document.getElementById('end-match-btn').classList.add('hidden');
  document.getElementById('multi-btn').classList.add('hidden');
  document.getElementById('title-boss-btn').classList.add('hidden');
  document.getElementById('menu-overlay').classList.remove('is-paused');
  document.getElementById('victory-overlay').classList.add('hidden');
  document.getElementById('multi-overlay').classList.add('hidden');

  // Reset stats
  game.wave = 1;
  game.inShootingRange = shootingRange;
  game.cheatMode = cheatMode;
  game.intermission = false;
  game.enemiesRemainingToSpawn = 0;
  game.score = 0;
  game.credits = cheatMode ? 100000 : 100;
  game.totalKills = 0;
  game.headshotKills = 0;
  game.comboCount = 0;
  game.comboTimer = 0;
  game.shakeIntensity = 0;
  game.gameOver = false;
  game.runStartBest = game.bestScore;
  game.inShop = false;
  game.paused = false;
  game.running = true;

  Object.values(game.upgrades).forEach(u => { u.level = 0; });

  const p = game.player;
  p.pos.set(0, 2.2, 22);
  p.vel.set(0, 0, 0);
  p.yaw = 0;
  p.pitch = 0;
  p.maxHp = 100;
  p.hp = 100;
  p.stamina = 100;
  p.grenadeCooldown = 0;
  p.dmgMult = cheatMode ? CHEAT_DAMAGE_MULT : 1;
  p.fireRateMult = 1.0;
  p.reloadSpeedMult = 1.0;
  p.moveSpeedMult = 1.0;
  p.hpRegenLevel = 0;
  p.reviveTokens = 0;
  p.invulnTimer = 0;
  p.reviveBlastPending = false;
  p.isReloading = false;
  p.reloadTimer = 0;
  p.fireCooldown = 0;
  p.recoilOffset = 0;
  p.isSliding = false;
  p.airSlideBoost = false;
  p.slideTimer = 0;
  p.isSprinting = false;
  p.sprintExhausted = false;
  p.stepTimer = 0;
  p.stepAlt = false;
  p.onGround = false;
  p.currentEyeHeight = p.eyeHeight;
  mouseDownLeft = false;
  mouseDownRight = false;
  setAds(false);
  camera.fov = 75;
  camera.updateProjectionMatrix();
  weaponGroup.position.set(0.28, -0.24, -0.45);
  document.getElementById('reload-bar-wrap').classList.add('hidden');
  document.getElementById('reload-bar').style.width = '0%';

  Object.assign(game.contract, { pending: false, active: false, deposit: 0, elitesToSpawn: 0 });
  updateStatusTags();

  initWeapons();
  switchWeapon(0);
  updateHealthHUD();
  updateWeaponHUD();
  updateBossHUD();

  document.getElementById('hud').classList.remove('hidden');
  document.getElementById('top-bar').classList.toggle('hidden', shootingRange);
  document.getElementById('range-hud').classList.toggle('hidden', !shootingRange);
  document.getElementById('cheat-hud').classList.toggle('hidden', !cheatMode);
  document.getElementById('menu-overlay').classList.add('hidden');
  document.getElementById('gameover-overlay').classList.add('hidden');
  document.getElementById('shop-overlay').classList.add('hidden');

  if (shootingRange) {
    for (const [x, z] of [[0, 19.5], [-5, 10], [5, 10], [-16, -20], [16, -20]]) {
      spawnEnemy('grunt', false, { x, z, maxHp: 65 });
    }
    document.getElementById('range-target-count').textContent = '0';
    rangeGuideStep = storageGet('cyber_arena_range_guide_seen') ? -1 : 0;
    renderRangeGuide();
    showAnnouncement(touchDevice.matches ? '射撃場 // 左下で移動・画面をドラッグして視点操作' : '射撃場 // ESC でメニュー');
  } else if (!skipWaveStart) {
    startWave(1);
  }
  requestLock();
}

document.getElementById('start-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (!game.running) {
    if (typeof mp !== 'undefined' && mp.inLobby) mp.disconnectAndReset();
    resetAndStartGame();
  } else {
    requestLock();
  }
});

document.getElementById('quit-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  quitToTitle();
});

document.getElementById('restart-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  resetAndStartGame();
});

document.getElementById('resume-from-shop-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  closeShop();
});

document.getElementById('next-wave-shop-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (typeof mp !== 'undefined' && mp.active) {
    mp.onPressNextWave();
    return;
  }
  closeShop();
  if (game.intermission) {
    startWave(game.wave + 1);
  }
});

const sensSlider = document.getElementById('sens-slider');
const bgmSlider = document.getElementById('bgm-slider');
const sfxSlider = document.getElementById('sfx-slider');
const bgmMuteBtn = document.getElementById('bgm-mute-btn');
const invertYBtn = document.getElementById('invert-y-btn');
const gameplaySliders = [
  { id: 'ads-sens', property: 'adsSensitivity', scale: 1 },
  { id: 'shake', property: 'shakeStrength', scale: 100 },
  { id: 'flash', property: 'flashStrength', scale: 100 }
];
const bindableCodes = [
  ...Array.from('ABCDEFGHIJKLMNOPRSTUVWXYZ', letter => `Key${letter}`).filter(code => !['KeyB', 'KeyM', 'KeyN'].includes(code)),
  ...Array.from('0123456789', digit => `Digit${digit}`),
  'Space', 'ShiftLeft', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'
];

function keyLabel(code) {
  return code === 'ShiftLeft' ? 'Shift' : code.replace(/^(Key|Digit|Arrow)/, prefix => prefix === 'Arrow' ? '矢印 ' : '');
}

const rangeGuideSteps = [
  { action: 'move', text: () => touchDevice.matches ? '左下のスティックで移動' : `${['forward', 'left', 'back', 'right'].map(action => keyLabel(keyBindings[action])).join(' / ')} で移動` },
  { action: 'shoot', text: () => touchDevice.matches ? '「射撃」をタップして標的を撃つ' : '左クリックで標的を撃つ' },
  { action: 'reload', text: () => touchDevice.matches ? '「装填」で撃った銃をリロード' : `${keyLabel(keyBindings.reload)} で撃った銃をリロード` },
  { action: 'knife', text: () => touchDevice.matches ? '「ナイフ」で持ち替える' : `${keyLabel(keyBindings.knife)} でナイフに持ち替える` }
];

function renderRangeGuide() {
  const guide = document.getElementById('range-guide');
  const step = rangeGuideSteps[rangeGuideStep];
  guide.classList.toggle('hidden', !step);
  document.getElementById('range-guide-skip').classList.toggle('hidden', !step);
  const skipHint = touchDevice.matches ? '一時停止メニューでスキップ可' : 'Esc でスキップ可';
  if (step) guide.textContent = `操作ガイド ${rangeGuideStep + 1}/${rangeGuideSteps.length}　${step.text()}（${skipHint}）`;
}

function finishRangeGuide() {
  rangeGuideStep = -1;
  storageSet('cyber_arena_range_guide_seen', '1');
  renderRangeGuide();
}

function advanceRangeGuide(action) {
  if (rangeGuideSteps[rangeGuideStep]?.action !== action) return;
  rangeGuideStep++;
  if (rangeGuideStep === rangeGuideSteps.length) {
    finishRangeGuide();
    showAnnouncement('操作ガイド完了');
  } else {
    renderRangeGuide();
  }
}

function syncKeyBindings() {
  document.querySelectorAll('[data-key-binding]').forEach(select => {
    select.value = keyBindings[select.dataset.keyBinding];
  });
  document.querySelectorAll('[data-key-label]').forEach(el => {
    const action = el.dataset.keyLabel;
    const label = keyLabel(keyBindings[action]);
    el.textContent = action === 'grenade' && keyBindings.grenade === 'KeyG' ? `${label} / Q` : label;
  });
  renderRangeGuide();
}

const keyBindingList = document.getElementById('key-bindings');
for (const [action, [name]] of Object.entries(KEY_ACTIONS)) {
  const row = document.createElement('label');
  const select = document.createElement('select');
  select.dataset.keyBinding = action;
  for (const code of bindableCodes) {
    select.add(new Option(keyLabel(code), code));
  }
  select.addEventListener('change', () => {
    const previous = keyBindings[action];
    const other = Object.keys(keyBindings).find(key => keyBindings[key] === select.value);
    if (other) keyBindings[other] = previous;
    keyBindings[action] = select.value;
    syncKeyBindings();
    saveSettings();
  });
  row.append(name, select);
  keyBindingList.appendChild(row);
}

document.getElementById('reset-bindings-btn').addEventListener('click', () => {
  Object.assign(keyBindings, DEFAULT_KEYS);
  syncKeyBindings();
  saveSettings();
});
document.getElementById('range-guide-skip').addEventListener('click', finishRangeGuide);

function applyGameplaySlider({ id, property, scale }, value) {
  const slider = document.getElementById(`${id}-slider`);
  const display = Math.round(value * scale * 100) / 100;
  game[property] = display / scale;
  slider.value = String(display);
  document.getElementById(`${id}-val`).textContent = scale === 100 ? `${display}%` : display.toFixed(2);
}

function updateBgmMuteUI() {
  bgmMuteBtn.textContent = sfx.bgmMuted ? 'MUTE' : 'ON';
  bgmMuteBtn.classList.toggle('muted', sfx.bgmMuted);
}

function updateInvertYUI() {
  invertYBtn.textContent = game.invertY ? 'ON' : 'OFF';
  invertYBtn.classList.toggle('active', game.invertY);
  invertYBtn.classList.toggle('off', !game.invertY);
}

function applySensitivity(val) {
  game.sensitivity = val;
  sensSlider.value = String(val);
  document.getElementById('sens-val').textContent = val.toFixed(1);
  // Keep the lobby's copy of the slider in sync
  const mpSens = document.getElementById('mp-sens-slider');
  if (mpSens) mpSens.value = String(val);
  const mpSensVal = document.getElementById('mp-sens-val');
  if (mpSensVal) mpSensVal.textContent = val.toFixed(1);
}

function applyBgmVolume(percent) {
  bgmSlider.value = String(percent);
  document.getElementById('bgm-val').textContent = `${percent}%`;
  sfx.setBgmVolume(percent / 100);
}

function applySfxVolume(percent) {
  sfxSlider.value = String(percent);
  document.getElementById('sfx-val').textContent = `${percent}%`;
  sfx.setSfxVolume(percent / 100);
}

function saveSettings() {
  storageSet(STORAGE_KEYS.settings, JSON.stringify({
    sensitivity: game.sensitivity,
    adsSensitivity: game.adsSensitivity,
    shakeStrength: game.shakeStrength,
    flashStrength: game.flashStrength,
    keyBindings,
    bgmVolume: parseInt(bgmSlider.value, 10),
    sfxVolume: parseInt(sfxSlider.value, 10),
    bgmMuted: sfx.bgmMuted,
    invertY: game.invertY
  }));
}

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(storageGet(STORAGE_KEYS.settings) || '{}') || {};
  } catch (err) {
    saved = {};
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  if (Number.isFinite(saved.sensitivity)) applySensitivity(clamp(saved.sensitivity, 0.2, 2.5));
  for (const setting of gameplaySliders) {
    const { id, property, scale } = setting;
    const slider = document.getElementById(`${id}-slider`);
    const fallback = property === 'adsSensitivity' ? game.sensitivity * 0.5 : game[property];
    const value = Number.isFinite(saved[property]) ? saved[property] : fallback;
    applyGameplaySlider(setting, clamp(value, Number(slider.min) / scale, Number(slider.max) / scale));
  }
  const loadedKeys = Object.entries(DEFAULT_KEYS).map(([action, code]) => {
    const savedCode = saved.keyBindings?.[action];
    return [action, bindableCodes.includes(savedCode) ? savedCode : code];
  });
  if (new Set(loadedKeys.map(([, code]) => code)).size === loadedKeys.length) {
    Object.assign(keyBindings, Object.fromEntries(loadedKeys));
  }
  syncKeyBindings();
  if (Number.isFinite(saved.bgmVolume)) applyBgmVolume(clamp(Math.round(saved.bgmVolume), 0, 100));
  if (Number.isFinite(saved.sfxVolume)) applySfxVolume(clamp(Math.round(saved.sfxVolume), 0, 100));
  if (typeof saved.bgmMuted === 'boolean') sfx.bgmMuted = saved.bgmMuted;
  if (typeof saved.invertY === 'boolean') game.invertY = saved.invertY;
  updateBgmMuteUI();
  updateInvertYUI();
}

sensSlider.addEventListener('input', (e) => {
  applySensitivity(parseFloat(e.target.value));
  saveSettings();
});

document.getElementById('mp-sens-slider').addEventListener('input', (e) => {
  applySensitivity(parseFloat(e.target.value));
  saveSettings();
});

bgmSlider.addEventListener('input', (e) => {
  applyBgmVolume(parseInt(e.target.value, 10));
  saveSettings();
});

sfxSlider.addEventListener('input', (e) => {
  applySfxVolume(parseInt(e.target.value, 10));
  saveSettings();
});

bgmMuteBtn.addEventListener('click', (e) => {
  e.currentTarget.blur();
  sfx.toggleBgmMute();
  updateBgmMuteUI();
  saveSettings();
});

invertYBtn.addEventListener('click', (e) => {
  e.currentTarget.blur();
  game.invertY = !game.invertY;
  updateInvertYUI();
  saveSettings();
});

for (const setting of gameplaySliders) {
  document.getElementById(`${setting.id}-slider`).addEventListener('input', (e) => {
    applyGameplaySlider(setting, Number(e.target.value) / setting.scale);
    saveSettings();
  });
}
loadSettings();

// ==================== HOME SCREEN ====================
function selectHomeTab(name) {
  document.querySelectorAll('.title-tab').forEach(tab => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('active', active);
    if (tab.getAttribute('role') === 'tab') tab.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.title-panel').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== name));
}

document.querySelectorAll('.title-tab').forEach(tab => {
  tab.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectHomeTab(tab.dataset.tab);
  });
});

let homeSelectedMode = 'solo';
function selectHomeMode(mode) {
  homeSelectedMode = mode;
  document.querySelectorAll('.home-mode').forEach(card => {
    const on = card.dataset.mode === mode;
    card.classList.toggle('active', on);
    card.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const playBtn = document.getElementById('play-btn');
  playBtn.classList.toggle('raid', mode === 'raid');
}

document.querySelectorAll('.home-mode').forEach(card => {
  card.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectHomeMode(card.dataset.mode);
  });
  card.addEventListener('dblclick', () => document.getElementById('play-btn').click());
});

document.querySelectorAll('[data-select-mode]').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectHomeMode(btn.dataset.selectMode);
    if (btn.dataset.openPanel) selectHomeTab(btn.dataset.openPanel);
  });
});

document.getElementById('play-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (homeSelectedMode === 'multi') document.getElementById('multi-btn').click();
  else if (homeSelectedMode === 'raid') document.getElementById('title-boss-btn').click();
  else if (homeSelectedMode === 'range') resetAndStartGame({ shootingRange: true });
  else if (homeSelectedMode === 'cheat') resetAndStartGame({ cheatMode: true });
  else document.getElementById('start-btn').click();
});

// ==================== WEAPON SKINS ====================
const WEAPON_SKINS = [
  { id: 'standard', name: 'STANDARD', desc: '標準の配色', accent: null, metal: 0x2c374b, dark: 0x18202c },
  { id: 'crimson', name: 'CRIMSON', desc: '深い赤の装甲', accent: 0xff2244, metal: 0x3d1820, dark: 0x1c0a0e },
  { id: 'gold', name: 'ROYAL GOLD', desc: '金のフレーム', accent: 0xffd24a, metal: 0x7a6328, dark: 0x2e2410 },
  { id: 'void', name: 'VOID', desc: '紫に光る闇', accent: 0xb44dff, metal: 0x221a38, dark: 0x0c0916 },
  { id: 'toxic', name: 'TOXIC', desc: '毒々しい緑', accent: 0x9dff2e, metal: 0x23301c, dark: 0x0f160b },
  { id: 'glacier', name: 'GLACIER', desc: '氷の白銀', accent: 0x8fe6ff, metal: 0xb8c7d6, dark: 0x5d6d80 },
  { id: 'sunset', name: 'SUNSET', desc: '夕焼けのオレンジ', accent: 0xff7a1a, metal: 0x3b2a22, dark: 0x1a110c }
];
const SKIN_STORAGE_KEY = 'cyber_arena_skins';
let equippedSkins = {};
try {
  equippedSkins = JSON.parse(storageGet(SKIN_STORAGE_KEY) || '{}') || {};
} catch (err) {
  equippedSkins = {};
}
let skinPreviewIdx = 0;

function applyWeaponSkin(idx, skinId) {
  const grp = weaponMeshes[idx];
  const w = BASE_WEAPONS[idx];
  const skin = WEAPON_SKINS.find(sk => sk.id === skinId) || WEAPON_SKINS[0];
  if (!grp || !w) return;
  const accent = skin.accent === null ? w.color : skin.accent;
  grp.userData.accentBase.setHex(accent);
  grp.userData.accentMat.color.setHex(accent);
  grp.userData.glassMat.color.setHex(accent);
  grp.userData.gunMat.color.setHex(skin.metal);
  grp.userData.darkMat.color.setHex(skin.dark);
  grp.userData.cssColor = '#' + new THREE.Color(accent).getHexString();
  grp.userData.lastAmmo = -1;
  drawGunAmmo(grp, w.magSize, w.magSize);
}

function equipSkin(idx, skinId) {
  equippedSkins[BASE_WEAPONS[idx].id] = skinId;
  storageSet(SKIN_STORAGE_KEY, JSON.stringify(equippedSkins));
  applyWeaponSkin(idx, skinId);
  renderSkinsPanel();
}

function renderSkinsPanel() {
  const list = document.getElementById('skin-weapon-list');
  const grid = document.getElementById('skin-grid');
  if (!list || !grid) return;
  list.innerHTML = '';
  BASE_WEAPONS.forEach((w, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'skin-weapon' + (i === skinPreviewIdx ? ' active' : '');
    b.innerHTML = `<span>${i + 1}</span>${w.name}`;
    b.addEventListener('click', (e) => {
      e.currentTarget.blur();
      skinPreviewIdx = i;
      renderSkinsPanel();
    });
    list.appendChild(b);
  });

  const w = BASE_WEAPONS[skinPreviewIdx];
  const current = equippedSkins[w.id] || 'standard';
  document.getElementById('skin-weapon-name').textContent = w.name;
  document.getElementById('skin-equipped-name').textContent = (WEAPON_SKINS.find(sk => sk.id === current) || WEAPON_SKINS[0]).name;

  grid.innerHTML = '';
  WEAPON_SKINS.forEach(sk => {
    const accent = sk.accent === null ? w.color : sk.accent;
    const toCss = hex => '#' + new THREE.Color(hex).getHexString();
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'skin-card' + (sk.id === current ? ' equipped' : '');
    card.innerHTML = `
      <span class="skin-swatch" style="background: linear-gradient(135deg, ${toCss(sk.dark)} 0 45%, ${toCss(sk.metal)} 45% 75%, ${toCss(accent)} 75% 100%)"></span>
      <strong>${sk.name}</strong>
      <span>${sk.id === current ? '装備中' : sk.desc}</span>
    `;
    card.addEventListener('click', (e) => {
      e.currentTarget.blur();
      equipSkin(skinPreviewIdx, sk.id);
    });
    grid.appendChild(card);
  });
}

BASE_WEAPONS.forEach((w, i) => applyWeaponSkin(i, equippedSkins[w.id] || 'standard'));
renderSkinsPanel();

// 3D showcase: on the title screen's skin tab the selected gun floats and turns behind the menu
const showcaseLight = new THREE.PointLight(0xffffff, 0, 6);
showcaseLight.position.set(0.2, 0.6, 0.4);
camera.add(showcaseLight);
let vmShowcaseOn = false;

function updateWeaponShowcase(dt) {
  const menu = document.getElementById('menu-overlay');
  const skinsTab = document.querySelector('.title-tab.active[data-tab="skins"]');
  const onTitle = !game.running && !menu.classList.contains('hidden');
  const want = onTitle && !!skinsTab;
  if (want) {
    vmShowcaseOn = true;
    weaponGroup.visible = true;
    weaponMeshes.forEach((m, i) => {
      m.visible = i === skinPreviewIdx;
      m.children.forEach(ch => { if (ch.userData.isArm) ch.visible = false; });
    });
    muzzleFlashMesh.visible = false;
    const t = performance.now() / 1000;
    weaponGroup.position.set(0.72, -0.08, -1.15);
    weaponGroup.rotation.set(0.12 + Math.sin(t * 0.8) * 0.04, Math.PI / 2 + Math.sin(t * 0.5) * 0.45, 0);
    showcaseLight.intensity = 2.2;
  } else if (vmShowcaseOn) {
    vmShowcaseOn = false;
    showcaseLight.intensity = 0;
    weaponMeshes.forEach((m, i) => {
      m.visible = i === game.player.currentWeaponIdx;
      m.children.forEach(ch => { if (ch.userData.isArm) ch.visible = true; });
    });
    weaponGroup.position.set(0.28, -0.24, -0.45);
    weaponGroup.rotation.set(0, 0, 0);
    weaponGroup.visible = !game.player.isAds;
  } else if (onTitle) {
    // Keep the idle first-person gun out of the way behind the home screen
    weaponGroup.visible = false;
  } else if (game.running && !weaponGroup.visible && !game.player.isAds) {
    weaponGroup.visible = true;
  }
}

// BOSS tab shortcuts
document.querySelectorAll('[data-boss-go]').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.currentTarget.blur();
    const go = btn.dataset.bossGo;
    if (go === 'multi') document.getElementById('multi-btn').click();
    else if (go === 'raid') document.getElementById('title-boss-btn').click();
    else document.getElementById('start-btn').click();
  });
});

function updateHomeProfile() {
  const name = storageGet('cyber_arena_player_name') || 'PILOT';
  document.getElementById('home-player-name').textContent = name;
  document.getElementById('play-player-name').textContent = name;
  document.getElementById('home-avatar').textContent = name.charAt(0).toUpperCase();
  const records = loadRecords();
  const best = Math.max(game.bestScore || 0, (records[0] || { score: 0 }).score);
  document.getElementById('home-best-score').textContent = best.toLocaleString();
  document.getElementById('career-best').textContent = best.toLocaleString();
  document.getElementById('career-wave').textContent = records.length ? String(Math.max(...records.map(r => r.wave || 0))) : '-';
  document.getElementById('career-kills').textContent = records.reduce((sum, r) => sum + (r.kills || 0), 0).toLocaleString();
}
updateHomeProfile();

document.getElementById('title-boss-btn').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (typeof mp !== 'undefined') {
    sfx.init();
    mp.startSoloEventBoss();
  }
});

renderRecords(document.getElementById('menu-records'), -1);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Pre-compile shaders for rockets / explosions / particles so the first launcher shot doesn't hitch
(function warmUpEffectShaders() {
  try {
    const warm = new THREE.Group();
    warm.add(new THREE.Mesh(ROCKET_CORE_GEO, ROCKET_BODY_MAT));
    warm.add(new THREE.Mesh(ROCKET_GLOW_GEO, ROCKET_GLOW_MAT));
    warm.add(new THREE.Mesh(SHOCKWAVE_GEO, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })));
    warm.add(new THREE.Mesh(PARTICLE_GEO, getParticleMaterial(0x00ff88)));
    warm.add(createGrenadeMesh().grp);
    warm.add(new THREE.Mesh(EXPLOSION_FLASH_GEO, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending })));
    scene.add(warm);
    renderer.compile(scene, camera);
    scene.remove(warm);
  } catch (err) {
    console.warn('Shader warm-up skipped:', err);
  }
})();

// ==================== MAIN ANIMATION LOOP ====================
let lastTime = performance.now();

let titleOrbitAngle = 0.6;

function animate(now) {
  updateTouchControls();
  requestAnimationFrame(animate);

  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  const mpActive = typeof mp !== 'undefined' && mp.active;
  if (mpActive) {
    if (game.running && !game.gameOver) {
      if (!game.paused && !game.inShop && !mp.localDead) {
        updatePlayer(dt);
      }
      updateEnemiesAndProjectiles(dt);
      updateDamageIndicators(dt);
      drawMinimap();
      ENEMY_CIRCUIT_TEX.offset.y = (ENEMY_CIRCUIT_TEX.offset.y - dt * 0.25) % 1;
    }
    mp.update(dt);
  } else if (game.running && !game.paused && !game.inShop && !game.gameOver) {
    updatePlayer(dt);
    updateEnemiesAndProjectiles(dt);
    updateDamageIndicators(dt);
    drawMinimap();
    // Circuit traces on enemy skins flow upward
    ENEMY_CIRCUIT_TEX.offset.y = (ENEMY_CIRCUIT_TEX.offset.y - dt * 0.25) % 1;
  }

  if (game.running && !game.gameOver) updateRaidShield(dt);

  updateWeaponShowcase(dt);

  // Title / lobby: slowly orbit the arena behind the menu
  if (!game.running && !mpActive) {
    titleOrbitAngle += dt * 0.08;
    camera.position.set(Math.cos(titleOrbitAngle) * 46, 17 + Math.sin(titleOrbitAngle * 0.7) * 3, Math.sin(titleOrbitAngle) * 46);
    camera.lookAt(0, 3, 0);
  }

  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
