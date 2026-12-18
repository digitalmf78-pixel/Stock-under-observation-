export const CHIME_MUTED_STORAGE_KEY = 'nse_v8_audio_chime_muted_v1';

export function isChimeMuted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (!window.localStorage) return false;
    return window.localStorage.getItem(CHIME_MUTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setChimeMuted(muted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (!window.localStorage) return;
    window.localStorage.setItem(CHIME_MUTED_STORAGE_KEY, String(muted));
  } catch {
    // ignore
  }
}

/**
 * Plays a clean, subtle 2-tone synthesized chime using the native Web Audio API.
 * 100% free, zero external audio files or paid services.
 */
export function playEntryTriggerChime(): void {
  if (typeof window === 'undefined') return;
  if (isChimeMuted()) return;

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;

    // Tone 1: D5 (587.33 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);

    gain1.gain.setValueAtTime(0, now);
    gain1.gain.linearRampToValueAtTime(0.12, now + 0.03);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 0.25);

    // Tone 2: A5 (880.00 Hz) - slight delay for melodic bell effect
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880.00, now + 0.12);

    gain2.gain.setValueAtTime(0, now + 0.12);
    gain2.gain.linearRampToValueAtTime(0.15, now + 0.15);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);

    osc2.start(now + 0.12);
    osc2.stop(now + 0.48);
  } catch {
    // Ignore browser autoplay restrictions or audio context errors
  }
}

export function testEntryTriggerChime(): void {
  try {
    if (typeof window !== 'undefined') {
      // Force resume / play regardless of stored mute setting for manual test button
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') void ctx.resume();
      }
    }
    playEntryTriggerChime();
  } catch {
    // ignore
  }
}
