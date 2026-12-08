import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../..')
const popup = readFileSync(path.join(root, 'src/components/MoveRequestPopup.tsx'), 'utf8')

// Plan mover/t7: the request alarm was a synthesized 880/1320 Hz siren that
// startled movers. It is now the soft marimba double ring the app also plays.
describe('move request alert sound', () => {
  it('plays /sounds/request-alert.mp3, not a synthesized siren', () => {
    expect(popup).toContain("'/sounds/request-alert.mp3'")
    expect(popup).not.toMatch(/getAlarmDataUrl|data:audio\/wav/)
  })

  it('ships the file in public/sounds', () => {
    const file = path.join(root, 'public/sounds/request-alert.mp3')
    expect(statSync(file).size).toBeGreaterThan(30_000)
  })

  it('warms the element up muted, and unmutes before a real ring', () => {
    expect(popup).toMatch(/audio\.muted = true[\s\S]*\.play\(\)[\s\S]*audio\.muted = false/)
    expect(popup).toMatch(/play: \(\) => \{[\s\S]*?audio\.muted = false[\s\S]*?audio\.play\(\)/)
  })
})
