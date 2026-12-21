# App Store Connect: App Privacy answers

What to enter under App Store Connect → Campable → App Privacy, and why each
answer is what it is. Written 2026-11-29 for MAINT-16, from the code on `dev`
plus this branch. The app's privacy manifest
(`web/ios/App/App/PrivacyInfo.xcprivacy`) declares the same data types, and the
policy at campable.co/privacy describes them in plain words. Change all three
together.

**Which build this describes.** Any build with MAINT-15 (PR #328): the app
bundles posthog-js with `disable_session_recording`,
`disable_external_dependency_loading` and `disable_surveys`
(`web/public/posthog-init.js`, native branch), so **the app records no session
replay** and loads no remote script. Replay stays on for the website only.
FEAT-14's consent prompt changes when analytics starts, not what is collected,
so it doesn't change these answers.

## Privacy Policy URL

`https://campable.co/privacy`

## Tracking

**Does this app track users?** No.

- No advertising SDK, no IDFA, no data broker, no data combined with other
  companies' data for advertising.
- Analytics is PostHog, first-party: the app posts to `https://campable.co/ingest`
  (`web/public/posthog-init.js:38`), which forwards only content-type, accept,
  user-agent, origin and referer, not the client IP (`src/pnw_campsites/api.py`,
  `posthog_proxy`). The PostHog project also has `anonymize_ips` on.
- So App Tracking Transparency isn't needed, and the manifest sets
  `NSPrivacyTracking` false with no tracking domains.

## Data collection

**Do you or your third-party partners collect data from this app?** Yes.

For every type below, answer **linked to the user: Yes** and **used for
tracking: No**. Everything is linked because PostHog identifies a signed-in
user by their numeric id (`web/src/hooks/useAuth.ts:48`) with
`person_profiles: 'always'` (`web/public/posthog-init.js:40`), and the server
stores all account data against the user.

| App Store Connect type | Purposes | Where it comes from |
|---|---|---|
| Contact Info → Email Address | App Functionality | Supabase sign-in; copied to our `users` table; sent to Stripe at checkout (`src/pnw_campsites/billing.py:108-110`) |
| Contact Info → Name | App Functionality | Optional display name, `users.display_name`. No longer sent to PostHog (this branch, `useAuth.ts:48`) |
| Identifiers → User ID | App Functionality, Analytics | Account id; PostHog `distinct_id` on client and server events (`src/pnw_campsites/posthog_client.py:30-53`) |
| Identifiers → Device ID | App Functionality, Analytics | APNs device token (`device_push_tokens`, `src/pnw_campsites/monitor/db.py:381`); PostHog's anonymous id before sign-in |
| Location → Precise Location | App Functionality | Addresses a user types as a search origin or saves as a default (`users.home_base`/`default_from`, `db.py:245-248`), stored in search history and geocoded via Nominatim (`src/pnw_campsites/geo.py`); and, after "Use my location", the phone's position rounded to ~1 km, sent for that one search and on to Mapbox, never stored (history keeps `here`, `routes/recommendations.py`; FEAT-25, `web/src/lib/nearMe.ts`) |
| Location → Coarse Location | Analytics | A listed starting city (Seattle, Bend, …) stays in the page URL PostHog records; typed addresses are scrubbed (`posthog-init.js:18-28`) |
| Search History | App Functionality, Analytics, Product Personalization | `search_history` table (`db.py:252`, saved from `web/src/hooks/useSearch.ts:296`); `search_executed` events; recommendations weight recent searches (`db.py:get_recommendation_affinities`) |
| User Content → Other User Content | App Functionality | Watches, trips, natural-language search queries and trip-planner messages, which go to Anthropic (`src/pnw_campsites/routes/search.py:628`, `routes/planner.py`) |
| Purchases → Purchase History | App Functionality, Analytics | Subscription status and Stripe ids on `users`; `subscription_started` etc. in PostHog (`billing.py:313`, `:458`, `:489`) |
| Usage Data → Product Interaction | Analytics | PostHog autocapture, page views and custom events |
| Diagnostics → Performance Data | Analytics | PostHog web vitals (project setting on) and search timings in `search_executed` |
| Diagnostics → Other Diagnostic Data | App Functionality, Analytics | JavaScript exceptions (`capture_exceptions: true`, `posthog-init.js:41`); server exceptions (`api.py`, `_send_exception_to_posthog`) |

**Not collected, so leave unticked:** Phone Number, Physical Address (an
origin address is entered as Location, see the note below), Other Contact Info;
Health, Fitness; Financial Info (card data stays on Stripe's page in the system
browser, `web/src/hooks/useBilling.ts:161`); Sensitive Info; Contacts; Emails or
Text Messages; Photos or Videos; Audio; Gameplay Content; Customer Support;
Browsing History; Advertising Data; Other Usage Data; Crash Data (there is no
native crash reporter until INFRA-24; JavaScript exceptions are under Other
Diagnostic Data); Other Data Types. Since v1.51.0 (FEAT-25) the app reads the
phone's position only after "Use my location"; that stays under Precise
Location, App Functionality only.

## Why these choices (for Max to check)

1. **Name is App Functionality only.** It was also Analytics while
   `identify()` sent `display_name` to PostHog. This branch stops that.
   Persons created before keep the property until it's unset in PostHog.
2. **A typed origin address counts as Precise Location**, not Physical Address.
   Apple's Location types are about where the user is or will be, and that's
   what an origin is. Declaring it as Physical Address too would also be
   defensible; Precise Location is the stricter of the two for review.
3. **Coarse Location for Analytics** is declared because PostHog keeps a listed
   city in `$current_url`. Dropping that from the URL scrub would remove it.
4. **Device ID covers the APNs token.** Apple doesn't say a push token is a
   Device ID, but declaring it costs nothing and matches common practice.
5. **Purchase History is Analytics too**, because the server sends
   subscription events with amounts to PostHog.
6. **Performance Data and Other Diagnostic Data, not Crash Data.** Nothing
   records native crashes yet.

## Privacy manifest

`web/ios/App/App/PrivacyInfo.xcprivacy`, in the App target's Copy Bundle
Resources:

- `NSPrivacyTracking` false, `NSPrivacyTrackingDomains` empty.
- `NSPrivacyCollectedDataTypes`: the twelve types in the table, each linked,
  not tracking, same purposes.
- `NSPrivacyAccessedAPITypes`: UserDefaults with reason `CA92.1` (the app's
  own data). `@capacitor/preferences` stores the Supabase session in
  UserDefaults and ships no manifest of its own. MAINT-15 moves the session to
  the Keychain (`@aparajita/capacitor-secure-storage`, no manifest and no
  required-reason APIs) but still links Preferences to migrate old sessions,
  so keep `CA92.1` while Preferences is in `CapApp-SPM/Package.swift`.
- Capacitor and CapacitorCordova ship their own manifests, both empty
  (`node_modules/@capacitor/ios/Capacitor/Capacitor/PrivacyInfo.xcprivacy`).
  `@capacitor/browser` and `@capacitor/push-notifications` use none of the
  required-reason APIs and ship none.

**Still to do by hand:** archive in Xcode, then Organizer → right-click the
archive → Generate Privacy Report, and check it lists the app's manifest and
the two Capacitor ones with no other required-reason API.

## If session replay is ever turned on in the app

Replays capture the text on screen, which includes the user's email and
display name in the account menu. Turning replay on in native would add
**Analytics** to Email Address and Name, in App Store Connect and in the
manifest, and change the policy's "The iPhone app doesn't record replays".

## Keeping this current

Anything that sends a new kind of data to a new place (a new provider, a new
PostHog property, a native plugin) changes three things: this doc, the
manifest and `web/src/pages/Privacy.tsx`. `web/src/__tests__/legal.test.tsx`
fails if the policy stops naming a third party it names today.
