import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Header } from '../inspector/ui.tsx'

// What a view's header says on the inspector's page, rendered as the page renders it.

/** The header's title, as it reads. */
const title = (given: string) => renderToStaticMarkup(<Header title={given} />).match(/<span class="title">([^<]*)/)?.[1]

describe("a view's header on the inspector's page", () => {
  it("starts a view's name with a capital, a page of your own included, and leaves a channel's as it is", () => {
    expect(title('Tasks')).toBe('Tasks')
    expect(title('home')).toBe('Home')
    expect(title('#web')).toBe('#web')
  })
})
