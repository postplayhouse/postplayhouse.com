<script lang="ts">
	import * as site from "$data/site"
	import { dateIsBetween } from "$helpers"
	const title = "Gifts"

	// The box office's free printed-card offer ends February 28, 2027.
	const mailingOffered = dateIsBetween("10/01/2026", "02/28/2027")
</script>

<svelte:head>
	<title>{title}</title>
</svelte:head>

<h1 class="h1">{title}</h1>

{#if mailingOffered}
	<div
		class="my-4 space-y-1.5 border-2 border-green-800 bg-green-100 p-4 dark:bg-green-900"
	>
		<h2 class="h2 dark:text-green-300">We'll Mail the Card for You</h2>

		<p>
			No matter when you purchase a Season Subscription or Gift Certificate, you
			can always print its card from the downloadable files below. Through
			February 28, 2027, you can also ask for a free printed card from your
			account at our <a class="link-green" href={site.ticketsLink}
				>Online Box Office</a
			>. We'll mail it straight to the recipient, or to you so you can hand it
			out yourself. Each card comes in its own white mailing envelope with a
			brown kraft inner envelope.
		</p>
	</div>
{/if}

<p class="my-4">
	When you buy a gift through our
	<a class="link-green" href={site.ticketsLink}>Online Box Office</a>, each Gift
	Certificate and Season Subscription gets a 12-digit gift code, which you can
	see any time in your account there. Print a card below, write the gift code in
	the "Gift Code" field, and give it to the recipient. Subscribers: even if it's
	not a gift, print off a subscription card for a convenient place to write down
	all the information about your shows after you reserve them.
</p>

<h2 class="h2">{site.season} Gift Certificate</h2>

<p>
	Gift certificates never expire and carry no fees. They work like cash for
	tickets, Season Subscriptions or a donation. To use one, sign in at
	<a class="link-green" href={site.ticketsLink}>boxoffice.postplayhouse.com</a>
	and enter the gift code, or call the box office at
	<a class="link-green" href={site.boxOfficePhoneLink}>{site.boxOfficePhone}</a
	>.
</p>

<p>Click to download.</p>

<p>
	<a
		href="/documents/{site.season}/gift-certificate.pdf"
		download
		class="mb-8 inline-block border-2 border-transparent hover:border-green-800"
		><img
			src="/documents/{site.season}/gift-certificate.jpg"
			alt="Gift Certificate"
			class="w-full max-w-md"
		/></a
	>
</p>

<h2 class="h2">{site.season} Season Subscription Card</h2>

<p>Click to download.</p>

<p>
	<a
		href="/documents/{site.season}/subscription-card.pdf"
		download
		class="mb-8 inline-block border-2 border-transparent hover:border-green-800"
		><img
			src="/documents/{site.season}/subscription-card.jpg"
			alt="Subscription Card"
			class="w-full max-w-md"
		/></a
	>
</p>

<h2 class="h2">Post Playhouse Season Subscription Presentation Card</h2>

<p>Click to download.</p>

<p>
	<a
		href="/documents/subscription-presenter.pdf"
		download
		class="mb-8 inline-block border-2 border-transparent hover:border-green-800"
		><img
			src="/documents/subscription-presenter.png"
			alt="Subscription Presentation Card"
			class="w-full max-w-md border-2 border-gray-200"
		/></a
	>
</p>
