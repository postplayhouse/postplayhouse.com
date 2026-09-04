import { cleanup, render } from "@testing-library/svelte"
import { afterEach, describe, expect, test } from "vitest"
import Page from "./+page.svelte"

afterEach(cleanup)

describe("program bios submitted content", () => {
	test("renders location, positions, staff positions, and bio HTML as inert text", () => {
		const attacks = {
			location: '<img class="location-attack" src=x onerror="alert(1)">',
			position:
				'<svg class="position-attack" onload="alert(2)"></svg> --- Lead',
			staff: '<iframe class="staff-attack" srcdoc="attack"></iframe> --- Staff',
			bio: '<script class="bio-attack">alert(3)</script>',
		}
		const people = [
			{
				first_name: "Position",
				last_name: "Person",
				location: attacks.location,
				positions: [attacks.position],
				bio: attacks.bio,
			},
			{
				first_name: "Staff",
				last_name: "Person",
				location: "Safe location",
				staff_positions: [attacks.staff],
				bio: "Safe bio",
			},
		]

		const view = render(Page, {
			data: {
				people,
				productions: [],
				historicalImages: { people: {}, seasons: {}, raffle: {} },
			},
		})

		expect(
			view.container.querySelector(".location-attack"),
		).not.toBeInTheDocument()
		expect(
			view.container.querySelector(".position-attack"),
		).not.toBeInTheDocument()
		expect(
			view.container.querySelector(".staff-attack"),
		).not.toBeInTheDocument()
		expect(view.container.querySelector(".bio-attack")).not.toBeInTheDocument()
		expect(view.getByText(attacks.location)).toBeInTheDocument()
		expect(view.getByText(/<svg.*— Lead/)).toBeInTheDocument()
		expect(view.getByText(/<iframe.*— Staff/)).toBeInTheDocument()
		expect(view.getByText(/<script class="bio-attack">/)).toBeInTheDocument()
	})
})
