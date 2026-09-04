import { cleanup, render } from "@testing-library/svelte"
import { afterEach, describe, expect, test } from "vitest"
import Bio from "./Bio.svelte"

afterEach(cleanup)

describe("Bio submitted content", () => {
	test.each(["positions", "staffPositions"] as const)(
		"renders hostile %s as text while converting em dashes",
		(field) => {
			const hostile = '<img src="x" onerror="alert(1)"> --- Director'
			const person = {
				name: "Safe Name",
				location: '<script class="location-attack">alert(1)</script>',
				image: undefined,
				bio: '<script class="bio-attack">alert(2)</script>',
				positions: field === "positions" ? [hostile] : [],
				staffPositions: field === "staffPositions" ? [hostile] : [],
				productionPositions: [],
				roles: [],
			}
			const view = render(Bio, { person })

			expect(view.container.querySelector("img")).not.toBeInTheDocument()
			expect(view.container.querySelector("script")).not.toBeInTheDocument()
			expect(view.getByText(/<img.*— Director/)).toBeInTheDocument()
			expect(
				view.getByText(/<script class="location-attack">/),
			).toBeInTheDocument()
			expect(view.getByText(/<script class="bio-attack">/)).toBeInTheDocument()
		},
	)
})
