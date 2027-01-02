import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { foldText, matchesText } from '../src/server/text-fold.ts'

const VECTORS = new URL('./text-fold-vectors.json', import.meta.url)
// The same file sits beside every other implementation of the fold: change every copy and this hash together.
const TEXT_VECTORS_SHA256 = 'e73151d5f9c6431ba6495c8fc52ddff9c8140fbd257630b91ec0bcd50256cc3f'
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { fold: [string, string][]; match: [string, string, boolean][] }

describe("Vercel's text fold", () => {
  it.each(vectors.fold)('folds %j to %j', (input, expected) => {
    expect(foldText(input)).toBe(expected)
  })

  it.each(vectors.match)('matches %j by %j: %s', (message, query, expected) => {
    expect(matchesText(message, query)).toBe(expected)
  })

  it('folds every Unicode scalar as the per-code-point analyzer rule does, ASCII included', () => {
    const mismatches: number[] = []
    for (let point = 0; point <= 0x10ffff; point++) {
      if (point >= 0xd800 && point <= 0xdfff) continue
      const s = String.fromCodePoint(point)
      if (foldText(s) !== Array.from(s, (c) => (c === 'İ' ? 'i' : c.toLowerCase())).join('').replaceAll('ς', 'σ')) mismatches.push(point)
    }
    expect(mismatches).toEqual([])
    for (const [message, query, expected] of [
      ['Deploy FAILED at 100%', 'deploy failed', true],
      ['deploy failed', 'DEPLOY FAILED', true],
      ['plain ascii', 'plain ascii', true],
      ['plain ascii', 'other', false],
    ] as const)
      expect(matchesText(message, query), `${message} / ${query}`).toBe(expected)
  })

  it('holds the vectors every other implementation of the fold holds', () => {
    expect(createHash('sha256').update(readFileSync(VECTORS)).digest('hex')).toBe(TEXT_VECTORS_SHA256)
  })
})
