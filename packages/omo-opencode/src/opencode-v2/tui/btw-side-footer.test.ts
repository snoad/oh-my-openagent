import { describe, expect, it } from "bun:test"

import type { BtwSideState } from "../../features/btw-side/tui-controller-types"
import { btwFooterLabel, createBtwSideFooter, parentBtwStatusLabel } from "./btw-side-footer"
import type { BtwDataSessionCache, BtwUiView } from "./btw-side-types"

// The prompt.footer contribution (plan task 39): the claim targets the
// prompt.footer slot with the append placement, the label derives from the
// controller state exactly like the V1 session_prompt_right label, and the
// cleanup unregisters the claim.

function slotRecorder(): { ui: BtwUiView; claims: Array<Record<string, unknown>> } {
  const claims: Array<Record<string, unknown>> = []
  const ui: BtwUiView = {
    slot(claim) {
      claims.push(claim as unknown as Record<string, unknown>)
      return () => {
        const index = claims.indexOf(claim as unknown as Record<string, unknown>)
        if (index >= 0) claims.splice(index, 1)
      }
    },
  }
  return { ui, claims }
}

const OPEN_SIDE_STATE: BtwSideState = {
  phase: "open",
  parentSessionID: "ses_parent",
  sideSessionID: "ses_side",
  owned: true,
}

describe("btwFooterLabel", () => {
  it("#given every controller phase #when the label derives #then the V1 label set holds", () => {
    // given / when / then
    expect(
      btwFooterLabel({
        state: { phase: "creating", parentSessionID: "ses_parent" },
        sessionID: "ses_parent",
        sideNumber: undefined,
        parentStatus: "main ready",
        reattaching: false,
      }),
    ).toBe("BTW starting...")

    expect(
      btwFooterLabel({
        state: OPEN_SIDE_STATE,
        sessionID: "ses_parent",
        sideNumber: undefined,
        parentStatus: "main ready",
        reattaching: false,
      }),
    ).toBe("BTW retained · ctrl+/ picker")

    expect(
      btwFooterLabel({
        state: OPEN_SIDE_STATE,
        sessionID: "ses_side",
        sideNumber: 2,
        parentStatus: "main working",
        reattaching: false,
      }),
    ).toBe("BTW #2 · main working · esc esc return · ctrl+/ picker · ctrl+c delete")

    expect(
      btwFooterLabel({
        state: OPEN_SIDE_STATE,
        sessionID: "ses_side",
        sideNumber: undefined,
        parentStatus: "main needs permission",
        reattaching: false,
      }),
    ).toBe("BTW side · main needs permission · esc esc return · ctrl+/ picker · ctrl+c delete")

    expect(
      btwFooterLabel({
        state: { phase: "closing", parentSessionID: "ses_parent", sideSessionID: "ses_side", owned: true },
        sessionID: "ses_side",
        sideNumber: undefined,
        parentStatus: "main ready",
        reattaching: false,
      }),
    ).toBe("BTW closing...")

    expect(
      btwFooterLabel({
        state: { phase: "closed" },
        sessionID: "ses_side",
        sideNumber: undefined,
        parentStatus: "main ready",
        reattaching: true,
      }),
    ).toBe("BTW from main · reattaching...")

    expect(
      btwFooterLabel({
        state: { phase: "closed" },
        sessionID: "ses_unrelated",
        sideNumber: undefined,
        parentStatus: "main ready",
        reattaching: false,
      }),
    ).toBeUndefined()
  })

  it("#given pending parent requests #when the parent status derives #then permission, forms and busy order like V1", () => {
    // given
    const cache = (
      overrides?: Partial<{
        permissions: number
        forms: number
        status: "idle" | "running"
      }>,
    ): BtwDataSessionCache => ({
      list: () => [],
      get: () => undefined,
      status: () => overrides?.status ?? "idle",
      message: { list: () => [] },
      permission: { list: () => Array.from({ length: overrides?.permissions ?? 0 }) },
      form: { list: () => Array.from({ length: overrides?.forms ?? 0 }) },
    })

    // when / then
    expect(parentBtwStatusLabel(cache({ permissions: 1 }), "ses_parent")).toBe("main needs permission")
    expect(parentBtwStatusLabel(cache({ forms: 1 }), "ses_parent")).toBe("main needs input")
    expect(parentBtwStatusLabel(cache({ status: "running" }), "ses_parent")).toBe("main working")
    expect(parentBtwStatusLabel(cache(), "ses_parent")).toBe("main ready")
    expect(parentBtwStatusLabel(undefined, "ses_parent")).toBe("main ready")
  })
})

describe("createBtwSideFooter", () => {
  it("#given a factory-less host #when the footer registers #then the claim lands synchronously on prompt.footer and renders the label", () => {
    // given
    const { ui, claims } = slotRecorder()
    let renderedSessionID: string | undefined
    const footer = createBtwSideFooter({
      ui,
      label: (sessionID) => (sessionID === "ses_parent" ? "BTW retained · ctrl+/ picker" : undefined),
      onRender: (sessionID) => {
        renderedSessionID = sessionID
      },
      renderText: (label) => ({ text: label }),
    })

    // then
    expect(footer.claimRequested).toBe(true)
    expect(claims).toHaveLength(1)
    expect(claims[0]?.append).toBe("prompt.footer")

    // when
    const rendered = (claims[0]?.render as (input: unknown) => unknown)({
      sessionID: "ses_parent",
      mode: "normal",
      showDetails: false,
    })

    // then
    expect(rendered).toEqual({ text: "BTW retained · ctrl+/ picker" })
    expect(renderedSessionID).toBe("ses_parent")

    // when an unrelated session renders or the input is malformed
    const unlabeled = (claims[0]?.render as (input: unknown) => unknown)({
      sessionID: "ses_other",
      mode: "normal",
      showDetails: false,
    })
    const malformed = (claims[0]?.render as (input: unknown) => unknown)({ mode: "nonsense" })

    // then
    expect(unlabeled).toBeUndefined()
    expect(malformed).toBeUndefined()
  })

  it("#given the cleanup runs #when the host re-renders #then the claim is gone", () => {
    // given
    const { ui, claims } = slotRecorder()
    const footer = createBtwSideFooter({
      ui,
      label: () => "BTW starting...",
      renderText: (label) => ({ text: label }),
    })
    expect(claims).toHaveLength(1)

    // when
    footer.unregister()

    // then
    expect(claims).toHaveLength(0)
    footer.unregister()
    expect(claims).toHaveLength(0)
  })

  it("#given a label change #when rerender runs #then the claim is replaced once and the fresh render returns the new label", () => {
    // given
    const { ui, claims } = slotRecorder()
    let label = "BTW starting..."
    const footer = createBtwSideFooter({
      ui,
      label: () => label,
      renderText: (text) => ({ text }),
    })
    const firstClaim = claims[0]

    // when
    label = "BTW retained · ctrl+/ picker"
    footer.rerender()

    // then
    expect(claims).toHaveLength(1)
    expect(claims[0]).not.toBe(firstClaim)
    const rendered = (claims[0]?.render as (input: unknown) => unknown)({
      sessionID: "ses_parent",
      mode: "normal",
      showDetails: false,
    })
    expect(rendered).toEqual({ text: "BTW retained · ctrl+/ picker" })
  })

  it("#given the footer unregisters #when rerender runs #then no claim lands again", () => {
    // given
    const { ui, claims } = slotRecorder()
    const footer = createBtwSideFooter({
      ui,
      label: () => "BTW starting...",
      renderText: (text) => ({ text }),
    })
    expect(claims).toHaveLength(1)

    // when
    footer.unregister()
    footer.rerender()

    // then
    expect(claims).toHaveLength(0)
  })

  it("#given no slot member #when the footer registers #then nothing is claimed", () => {
    // given / when
    const footer = createBtwSideFooter({
      ui: {},
      label: () => "BTW starting...",
      renderText: (label) => ({ text: label }),
    })

    // then
    expect(footer.claimRequested).toBe(false)
    footer.unregister()
  })
})
