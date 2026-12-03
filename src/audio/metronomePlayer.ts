import { scheduleClick } from './scheduleClick'

export type BeatSound = 'accent' | 'normal' | 'mute'
export type BeatSounds = readonly [BeatSound, BeatSound, BeatSound, BeatSound]

export type IntervalMuteSettings = {
  enabled: boolean
  seconds: number
}

export type IntervalMuteState = {
  phase: 'audible' | 'muted'
  remainingSeconds: number
}

export type MetronomeBeatCallback = (index: number | undefined) => void
export type IntervalMuteStateCallback = (state: IntervalMuteState | undefined) => void

export const DEFAULT_METRONOME_BPM = 120
export const DEFAULT_BEAT_SOUNDS: BeatSounds = ['accent', 'normal', 'normal', 'normal']
export const DEFAULT_INTERVAL_MUTE_SECONDS = 10
export const MIN_INTERVAL_MUTE_SECONDS = 1
export const MAX_INTERVAL_MUTE_SECONDS = 300
export const DEFAULT_INTERVAL_MUTE: IntervalMuteSettings = {
  enabled: false,
  seconds: DEFAULT_INTERVAL_MUTE_SECONDS,
}

const SCHEDULE_INTERVAL_MS = 25
const LOOKAHEAD_SECONDS = 0.09
const MINIMUM_LEAD_SECONDS = 0.02
// Bias slightly past exact beat boundaries so floating-point accumulation never leaves a boundary beat in the prior phase.
const BOUNDARY_EPSILON_SECONDS = 1e-6

export function clampIntervalSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_INTERVAL_MUTE_SECONDS
  return Math.min(MAX_INTERVAL_MUTE_SECONDS, Math.max(MIN_INTERVAL_MUTE_SECONDS, Math.round(seconds)))
}

function getIntervalMuteStateAt(elapsedSeconds: number, intervalSeconds: number): IntervalMuteState {
  const safeElapsed = Math.max(0, elapsedSeconds + BOUNDARY_EPSILON_SECONDS)
  const cycleSeconds = intervalSeconds * 2
  const position = safeElapsed % cycleSeconds
  const phase = position >= intervalSeconds ? 'muted' : 'audible'
  const phaseRemaining = phase === 'audible' ? intervalSeconds - position : cycleSeconds - position
  const remainingSeconds = Math.max(1, Math.min(intervalSeconds, Math.ceil(phaseRemaining)))
  return { phase, remainingSeconds }
}

export class MetronomePlayer {
  private context: AudioContext | undefined
  private timer: number | undefined
  private bpm = DEFAULT_METRONOME_BPM
  private sounds = DEFAULT_BEAT_SOUNDS
  private intervalMute: IntervalMuteSettings = DEFAULT_INTERVAL_MUTE
  private cycleStartAt: number | undefined
  private lastIntervalState: IntervalMuteState | undefined
  private onIntervalState: IntervalMuteStateCallback | undefined

  setSettings(
    bpm: number,
    sounds: BeatSounds,
    intervalMute: IntervalMuteSettings = DEFAULT_INTERVAL_MUTE,
  ): void {
    const normalizedIntervalMute: IntervalMuteSettings = {
      enabled: intervalMute.enabled,
      seconds: clampIntervalSeconds(intervalMute.seconds),
    }
    const intervalChanged =
      this.intervalMute.enabled !== normalizedIntervalMute.enabled ||
      (normalizedIntervalMute.enabled && this.intervalMute.seconds !== normalizedIntervalMute.seconds)

    this.bpm = bpm
    this.sounds = sounds
    this.intervalMute = normalizedIntervalMute

    if (intervalChanged) {
      this.cycleStartAt = undefined
      if (!normalizedIntervalMute.enabled) {
        this.emitIntervalState(undefined)
      } else if (this.context) {
        this.emitIntervalState({
          phase: 'audible',
          remainingSeconds: normalizedIntervalMute.seconds,
        })
      }
    }
  }

  async start(onBeat: MetronomeBeatCallback, onIntervalState?: IntervalMuteStateCallback): Promise<void> {
    if (this.context) return
    const context = new AudioContext()
    this.context = context

    try {
      await context.resume()
    } catch (error) {
      if (this.context !== context) return
      this.stop()
      throw error
    }
    if (this.context !== context) return

    this.onIntervalState = onIntervalState
    let lastBeatAt: number | undefined
    let nextBeatIndex = 0
    let queuedBeat: { index: number; time: number; muted: boolean } | undefined

    const update = () => {
      const now = context.currentTime
      if (queuedBeat && queuedBeat.time <= now) {
        onBeat(queuedBeat.muted ? undefined : queuedBeat.index)
        queuedBeat = undefined
      }

      if (this.intervalMute.enabled && this.cycleStartAt !== undefined) {
        this.emitIntervalState(getIntervalMuteStateAt(now - this.cycleStartAt, this.intervalMute.seconds))
      }

      const nextBeatAt = lastBeatAt === undefined ? now : lastBeatAt + 60 / this.bpm
      if (nextBeatAt > now + LOOKAHEAD_SECONDS) return

      // Use the audio clock for playback and leave time for a late scheduler tick.
      const time = Math.max(nextBeatAt, now + MINIMUM_LEAD_SECONDS)
      let intervalMuted = false
      if (this.intervalMute.enabled) {
        this.cycleStartAt ??= time
        intervalMuted = getIntervalMuteStateAt(time - this.cycleStartAt, this.intervalMute.seconds).phase === 'muted'
      }

      const sound = this.sounds[nextBeatIndex]
      if (!intervalMuted && sound !== 'mute') {
        scheduleClick(context, time, sound === 'accent', sound === 'accent' ? 1 : 0.7)
      }
      queuedBeat = { index: nextBeatIndex, time, muted: intervalMuted }
      lastBeatAt = time
      nextBeatIndex = (nextBeatIndex + 1) % this.sounds.length

      if (this.intervalMute.enabled && this.cycleStartAt !== undefined) {
        this.emitIntervalState(getIntervalMuteStateAt(now - this.cycleStartAt, this.intervalMute.seconds))
      }
    }

    update()
    this.timer = window.setInterval(update, SCHEDULE_INTERVAL_MS)
  }

  stop(): void {
    window.clearInterval(this.timer)
    this.timer = undefined
    this.cycleStartAt = undefined
    this.lastIntervalState = undefined
    this.onIntervalState = undefined
    const context = this.context
    this.context = undefined
    if (context) void context.close()
  }

  private emitIntervalState(next: IntervalMuteState | undefined): void {
    if (
      this.lastIntervalState?.phase === next?.phase &&
      this.lastIntervalState?.remainingSeconds === next?.remainingSeconds
    ) {
      return
    }
    this.lastIntervalState = next
    this.onIntervalState?.(next)
  }
}
