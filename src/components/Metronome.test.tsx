import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scheduleClick } from '../audio/scheduleClick'
import { Metronome } from './Metronome'

vi.mock('../audio/scheduleClick', () => ({ scheduleClick: vi.fn() }))

class TestAudioContext {
  private startedAt = Date.now()

  get currentTime() {
    return (Date.now() - this.startedAt) / 1000
  }

  resume = vi.fn().mockResolvedValue(undefined)
  close = vi.fn().mockResolvedValue(undefined)
}

function advanceClock(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', TestAudioContext)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const touchPointer = { button: 0, pointerType: 'touch', isPrimary: true }

it('changes tempo by one on tap and by ten when released before the first repeat', () => {
  render(<Metronome onHome={vi.fn()} />)
  const tempo = screen.getByLabelText('速度')
  const increase = screen.getByRole('button', { name: '加快速度' })

  fireEvent.pointerDown(increase, touchPointer)
  advanceClock(100)
  fireEvent.pointerUp(increase, touchPointer)
  fireEvent.click(increase, { detail: 1 })
  advanceClock(500)
  expect(tempo.textContent).toBe('121')

  fireEvent.pointerDown(increase, touchPointer)
  advanceClock(1000)
  fireEvent.pointerUp(increase, touchPointer)
  fireEvent.click(increase, { detail: 1 })
  advanceClock(1000)
  expect(tempo.textContent).toBe('131')
})

it('shortens the delay between repeats to a minimum of 250 ms and stops on cancellation', () => {
  render(<Metronome onHome={vi.fn()} />)
  const tempo = screen.getByLabelText('速度')
  const decrease = screen.getByRole('button', { name: '放慢速度' })

  fireEvent.pointerDown(decrease, touchPointer)
  for (const [delay, expectedBpm] of [[450, 110], [1000, 100], [750, 90], [500, 80], [250, 70], [250, 60]]) {
    advanceClock(delay - 1)
    expect(tempo.textContent).toBe(String(expectedBpm + 10))
    advanceClock(1)
    expect(tempo.textContent).toBe(String(expectedBpm))
  }

  fireEvent.pointerCancel(decrease, touchPointer)
  advanceClock(1000)
  expect(tempo.textContent).toBe('60')
})

it('stops the hold timer when the tempo reaches its limit', () => {
  render(<Metronome onHome={vi.fn()} />)
  const tempo = screen.getByLabelText('速度')
  const decrease = screen.getByRole<HTMLButtonElement>('button', { name: '放慢速度' })

  fireEvent.pointerDown(decrease, touchPointer)
  advanceClock(4200)
  expect(tempo.textContent).toBe('20')
  expect(decrease.disabled).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('counts muted beats and applies sound and tempo changes while playing', async () => {
  const { unmount } = render(<Metronome onHome={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '第 2 拍，普通' }))

  await act(async () => fireEvent.click(screen.getByRole('button', { name: '開始' })))
  advanceClock(25)
  expect(screen.getByRole('button', { name: '第 1 拍，重拍' }).getAttribute('aria-current')).toBe('true')
  expect(scheduleClick).toHaveBeenLastCalledWith(expect.any(TestAudioContext), 0.02, true, 1)

  advanceClock(500)
  expect(screen.getByRole('button', { name: '第 2 拍，靜音' }).getAttribute('aria-current')).toBe('true')
  expect(scheduleClick).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: '加快速度' }))
  fireEvent.click(screen.getByRole('button', { name: '第 3 拍，普通' }))
  fireEvent.click(screen.getByRole('button', { name: '第 3 拍，靜音' }))
  advanceClock(500)
  expect(screen.getByRole('button', { name: '第 3 拍，重拍' }).getAttribute('aria-current')).toBe('true')
  const lastClick = vi.mocked(scheduleClick).mock.lastCall
  expect(lastClick?.[1]).toBeCloseTo(0.52 + 60 / 121)
  expect(lastClick?.slice(2)).toEqual([true, 1])

  advanceClock(500)
  expect(screen.getByRole('button', { name: '第 4 拍，普通' }).getAttribute('aria-current')).toBe('true')
  advanceClock(500)
  expect(screen.getByRole('button', { name: '第 1 拍，重拍' }).getAttribute('aria-current')).toBe('true')

  const context = lastClick?.[0]
  unmount()
  expect(context?.close).toHaveBeenCalledOnce()
  advanceClock(500)
  expect(scheduleClick).toHaveBeenCalledTimes(4)
})

it('alternates between audible and muted intervals continuously until stopped or disabled', async () => {
  render(<Metronome onHome={vi.fn()} />)

  const toggle = screen.getByRole('switch', { name: '間歇靜音' })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(screen.getByLabelText<HTMLInputElement>('間隔秒數').value).toBe('10')

  await act(async () => fireEvent.click(screen.getByRole('button', { name: '開始' })))

  // First 10 seconds at 120 BPM (0.5s/beat): beats 0..19 are audible (20 clicks total).
  advanceClock(25)
  expect(screen.getByText('播放聲音中')).toBeTruthy()
  expect(screen.getByText('10 秒後靜音')).toBeTruthy()
  expect(screen.getByRole('button', { name: '第 1 拍，重拍' }).getAttribute('aria-current')).toBe('true')
  expect(scheduleClick).toHaveBeenCalledTimes(1)

  advanceClock(9500)
  expect(scheduleClick).toHaveBeenCalledTimes(20)
  expect(screen.getByText('1 秒後靜音')).toBeTruthy()
  expect(screen.getByRole('button', { name: '第 4 拍，普通' }).getAttribute('aria-current')).toBe('true')

  // Crossing 10s enters the muted phase; beat clock keeps advancing without playing audio or flashing beats.
  advanceClock(500)
  expect(scheduleClick).toHaveBeenCalledTimes(20)
  expect(screen.getByText('靜音中（節拍持續運行）')).toBeTruthy()
  expect(screen.getByText('10 秒後恢復聲音')).toBeTruthy()
  expect(screen.queryByRole('button', { current: 'true' })).toBeNull()

  advanceClock(9500)
  expect(scheduleClick).toHaveBeenCalledTimes(20)
  expect(screen.getByText('1 秒後恢復聲音')).toBeTruthy()

  // Crossing 20s resumes audio cleanly on beat 1 (accent).
  advanceClock(500)
  expect(scheduleClick).toHaveBeenCalledTimes(21)
  expect(scheduleClick).toHaveBeenLastCalledWith(expect.any(TestAudioContext), 20.02, true, 1)
  expect(screen.getByText('播放聲音中')).toBeTruthy()
  expect(screen.getByRole('button', { name: '第 1 拍，重拍' }).getAttribute('aria-current')).toBe('true')

  // Turning off interval mute during a muted phase resumes sound immediately without stopping.
  advanceClock(10000)
  expect(scheduleClick).toHaveBeenCalledTimes(40)
  expect(screen.getByText('靜音中（節拍持續運行）')).toBeTruthy()

  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByText('靜音中（節拍持續運行）')).toBeNull()

  advanceClock(500)
  expect(scheduleClick).toHaveBeenCalledTimes(41)
  expect(screen.getByRole('button', { name: '第 2 拍，普通' }).getAttribute('aria-current')).toBe('true')
})

it('adjusts interval seconds with stepper buttons and input clamping, and handles non-integer beat periods', async () => {
  render(<Metronome onHome={vi.fn()} />)
  fireEvent.click(screen.getByRole('switch', { name: '間歇靜音' }))

  const input = screen.getByLabelText<HTMLInputElement>('間隔秒數')
  const decrease = screen.getByRole<HTMLButtonElement>('button', { name: '減少間隔秒數' })
  const increase = screen.getByRole<HTMLButtonElement>('button', { name: '增加間隔秒數' })

  fireEvent.click(decrease)
  expect(input.value).toBe('9')
  fireEvent.click(increase)
  expect(input.value).toBe('10')

  fireEvent.change(input, { target: { value: '' } })
  fireEvent.blur(input)
  expect(input.value).toBe('10')

  fireEvent.change(input, { target: { value: '0' } })
  fireEvent.blur(input)
  expect(input.value).toBe('1')
  expect(decrease.disabled).toBe(true)

  // Set BPM to 90 (60/90s per beat) and interval to 2s (3 beats per phase) to verify boundary precision.
  const slowDown = screen.getByRole('button', { name: '放慢速度' })
  for (let step = 0; step < 30; step++) fireEvent.click(slowDown)
  expect(screen.getByLabelText('速度').textContent).toBe('90')

  fireEvent.click(increase)
  expect(input.value).toBe('2')

  await act(async () => fireEvent.click(screen.getByRole('button', { name: '開始' })))
  advanceClock(25)
  // At 90 BPM, beats occur at 0.02, 0.687, 1.353 (audible = 3 clicks), then 2.02, 2.687, 3.353 (muted), then 4.02 (audible).
  advanceClock(1500)
  expect(scheduleClick).toHaveBeenCalledTimes(3)

  advanceClock(2000)
  expect(scheduleClick).toHaveBeenCalledTimes(3)
  expect(screen.getByText('靜音中（節拍持續運行）')).toBeTruthy()

  advanceClock(600)
  expect(scheduleClick).toHaveBeenCalledTimes(4)
  expect(screen.getByText('播放聲音中')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '停止' }))
  expect(screen.queryByText('播放聲音中')).toBeNull()
})
