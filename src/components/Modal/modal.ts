import { browser } from "$app/environment"
import { onMount } from "svelte"

export type LifecycleRef<T> = { current: T | null }

/**
 * Mounts a bound element in a portal. Be sure to bind your ref.current to an
 * element that is guaranteed to be present when the component is first mounted,
 * or there will be trouble.
 *
 * @example
 * ```svelte
 * <script lang="ts">
 *   let ref = LifecycleRef<HTMLDivElement> = {current: null}
 *   lifecycle(ref)
 * </script>
 *
 * <!-- the parent is hidden, but the child with the `ref` will be appended
 * elsewhere in the DOM via `onMount` -->
 * <div class="hidden">
 *   <div bind:this="{ref.current}">Hello world</div>
 * </div>
 * ```
 */
export function mountInPortal(
	ref: LifecycleRef<HTMLElement>,
	portalClassName: string,
	inertBackground = false,
	onUnmount?: () => void,
) {
	if (browser)
		onMount(function createPortal() {
			const portal = document.createElement("div")
			const priorInert = new Map<HTMLElement, boolean>()
			const makeBackgroundInert = () => {
				if (!inertBackground) return
				for (const child of document.body.children) {
					if (!(child instanceof HTMLElement) || child === portal) continue
					if (!priorInert.has(child)) priorInert.set(child, child.inert)
					child.inert = true
				}
			}

			portal.className = portalClassName
			document.body.appendChild(portal)
			portal.appendChild(ref.current as HTMLElement)
			makeBackgroundInert()
			const observer = inertBackground
				? new MutationObserver(makeBackgroundInert)
				: undefined
			observer?.observe(document.body, { childList: true })

			return () => {
				observer?.disconnect()
				for (const [element, inert] of priorInert) element.inert = inert
				try {
					document.body.removeChild(portal)
				} catch {
					//
				}
				onUnmount?.()
			}
		})
}
