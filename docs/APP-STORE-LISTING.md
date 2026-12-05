# App Store Connect: listing and review notes

Draft for item 22 (US App Store submission), 2026-12-04. Copy is Max's call;
character limits are Apple's. Pair with `docs/APP-PRIVACY-LABEL.md`.

## App information

| Field | Value |
|---|---|
| Name (30) | Campable |
| Subtitle (30) | Find your camping weekend |
| Primary category | Travel |
| Secondary category | Navigation |
| Age rating | 4+ (no objectionable content) |
| Availability | United States only (the Pro upgrade links out to Stripe, which Apple allows in the US storefront) |
| Price | Free |
| Privacy Policy URL | https://campable.co/privacy |
| Support URL | https://campable.co/about |
| Marketing URL | https://campable.co |
| Copyright | 2026 Palouse Labs LLC |

## Promotional text (170)

> See which campgrounds still have open sites this weekend, across Recreation.gov, Washington State Parks and Oregon State Parks, sorted by drive time.

## Description (4000)

> Campable answers one question: where can I actually go camping this weekend?
>
> Search Recreation.gov, Washington State Parks and Oregon State Parks at once. Pick your dates, how far you'll drive and what you're sleeping in, and Campable shows the campgrounds that still have sites for those nights, closest first.
>
> • One search across federal and state booking systems in Washington, Oregon, Idaho, Montana, Wyoming and Northern California
> • Drive times from where you are, or from a city you pick
> • Site-level detail: which sites are open, which nights, and whether your tent, van or trailer fits
> • Watches: tell Campable what you want and get a push notification when a site frees up
> • Book on the park's own site, with your dates already filled in
>
> If a booking system can't be reached, Campable says so. It never shows a failed search as "no sites".
>
> Free: search, and up to 3 watches checked every 15 minutes.
> Pro ($5/month): unlimited watches, checked every 5 minutes. Cancel any time.

## Keywords (100)

`campsite,campground,camping,reservation,recreation.gov,state parks,availability,cancellation,rv,tent`

## What's New (first release)

> First release of Campable for iPhone.

## App Review information

- **Sign-in required:** Yes. Demo account: `appreview@campable.co` / (password set by Max, entered in App Store Connect only, never in this repo).
- **Contact:** Max, hello@campable.co.

### Notes for the reviewer

> Campable searches campsite availability across Recreation.gov and Washington and Oregon State Parks. The demo account already has a watch and a saved trip.
>
> Location: the app asks for location only when you tap "Use my location" (search bar → Where → under "Drive from"). It's used for drive times in that one search and isn't stored.
>
> Notifications: the app asks for permission when you turn on alerts for a watch (Watchlist tab). Alerts are sent when a watched campground gets an open site.
>
> Pro: Campable Pro is a $5/month subscription bought on our website through Stripe. In the app, "Upgrade" opens campable.co/pricing in the browser (US storefront external purchase link). No purchase is needed to review the app; every screen works on the free plan.
>
> Booking: "Book" opens the campground's own booking site (Recreation.gov or the state's), which we don't operate.
>
> Account deletion: Account tab → Delete account.

## Screenshots

Uploaded 2026-12-04 to the "iPhone with Dynamic Island (medium display)" slot,
which App Store Connect now scales to every iPhone size. Taken on the iPhone 17
Pro Max simulator (1320 × 2868, `docs/app-store-screenshots/`) and resized to
1206 × 2622 (`docs/app-store-screenshots/6.3/`):

1. Results for a weekend search with the answer line
2. A campground's site panel with open nights
3. Map view

Build 7 (1.52.0) is attached to the version.
