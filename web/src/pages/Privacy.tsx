import { Helmet } from "react-helmet-async";
import { AnalyticsOptOut } from "../components/AnalyticsOptOut";

export default function Privacy() {
  return (
    <>
      <Helmet>
        <title>Privacy · Campable</title>
        <meta
          name="description"
          content="What Campable collects on the web and in the iPhone app, the third parties that handle any of it, retention, and how to exercise your access and deletion rights."
        />
      </Helmet>

      <div className="legal-page">
        <header className="legal-header">
          <h1>Privacy Policy</h1>
          <p className="legal-meta">Last updated: 2026-12-04</p>
          <p className="about-lede">
            Campable is a campsite discovery tool, on the web at campable.co
            and as an iPhone app. This policy covers both. We collect what we
            need to run search, watches and billing, and every third party that
            handles any of it is listed below by name. We don&rsquo;t run ads,
            sell data, or track you across other companies&rsquo; apps and
            websites.
          </p>
        </header>

        <section className="legal-section" aria-labelledby="collect-heading">
          <h2 id="collect-heading">What we collect</h2>
          <ul className="about-list">
            <li>
              <strong>Account:</strong> your email address and password. Supabase
              runs sign-in: it stores your email and a hash of your password,
              and we never see the password itself. We keep your email and
              Supabase account ID in our own database, with an optional display
              name and the default starting place and search settings you save.
            </li>
            <li>
              <strong>Product data:</strong> the watches and trips you create,
              and your search history: the dates, filters, the place you searched
              from and any question you typed. It&rsquo;s stored against your
              account so it&rsquo;s there on every device, and recent searches
              shape the recommendations you see.
            </li>
            <li>
              <strong>Places you type:</strong> when you search from an address
              rather than one of our listed cities, we look up its coordinates
              (see Nominatim and Mapbox below). We keep those addresses out of
              our server logs, analytics events and recorded URLs. On the
              website, a session replay can still show one where it appears on
              the page, such as in your results headline.
            </li>
            <li>
              <strong>Your location:</strong> only when you tap &ldquo;Use my
              location&rdquo; and allow it. Your device rounds the position to
              about a kilometer and sends it to our server for that search,
              which passes it to Mapbox for drive times. We don&rsquo;t send it
              to Nominatim, store it, or put it in search history, links or
              analytics: those show &ldquo;your location&rdquo; instead. You can
              turn location off any time in your phone&rsquo;s or browser&rsquo;s
              settings.
            </li>
            <li>
              <strong>Billing:</strong> your Stripe customer ID, subscription ID
              and subscription status, and a record of Stripe&rsquo;s billing
              events. Payment happens on Stripe&rsquo;s own page, in your browser,
              including when you upgrade from the iPhone app. We never see your
              card number.
            </li>
            <li>
              <strong>Analytics:</strong> page views, taps and clicks, searches
              (dates, filters and result counts, without typed addresses or
              questions), errors and page performance. Once you sign in, these
              are linked to your account&rsquo;s numeric ID, not to your name or
              email. Our server also records some events itself, such as a
              subscription starting or an alert being sent.
            </li>
            <li>
              <strong>Session replay (website only):</strong> on campable.co,
              PostHog records how pages are used: what you see, click and
              scroll, plus the page&rsquo;s console messages. Anything you type
              into a form field is masked before it leaves your browser. Other
              text on the page, such as your search results or your display
              name, can appear in a replay. The iPhone app doesn&rsquo;t record
              replays.
            </li>
            <li>
              <strong>Alerts:</strong> how you chose to be alerted. On the web,
              that&rsquo;s your browser&rsquo;s push subscription. In the iPhone
              app, if you allow notifications, Apple gives the app a device
              token, the address Apple delivers alerts to. We store it against
              your account only to send your watch alerts, and delete it when
              you sign out, delete your account, or Apple tells us it no longer
              works. Alerts show the campground, dates and site on your lock
              screen; iOS Settings &rarr; Notifications &rarr; Show Previews
              &rarr; When Unlocked hides them until you unlock.
            </li>
            <li>
              <strong>Server logs:</strong> standard HTTP request metadata for
              debugging and abuse prevention. We use your IP address to apply
              daily usage limits; those counts are held in memory, not stored.
            </li>
          </ul>
        </section>

        <section className="legal-section" aria-labelledby="parties-heading">
          <h2 id="parties-heading">Third parties that touch your data</h2>
          <ul className="about-list">
            <li>
              <strong>Supabase:</strong> sign-in only. Sees your email, the hash
              of your password and when you sign in. Your watches, trips and
              searches live in our own database, not at Supabase.
            </li>
            <li>
              <strong>Stripe:</strong> payment processing. We give Stripe your
              email and account ID when you start a checkout. Stripe sees your
              billing details directly; we receive only IDs and subscription
              status.
            </li>
            <li>
              <strong>PostHog:</strong> product analytics, error tracking and
              (on the website) session replay, EU-hosted (eu.posthog.com). Sees the analytics and
              replays described above, linked to your account&rsquo;s numeric ID
              once you sign in. Requests go through campable.co, which
              doesn&rsquo;t pass your IP address on. You can turn this off below.
            </li>
            <li>
              <strong>Anthropic:</strong> AI features. When you type a question
              into search or talk to the trip planner, that text goes to
              Anthropic&rsquo;s Claude models to answer it, along with campground
              results. Recommendations send Claude your recent search tags and
              states. Alert wording sends the campground name and dates. Claude
              never receives your email or name. We don&rsquo;t store planner
              conversations; PostHog records only that a request ran and how
              long it took, not its text.
            </li>
            <li>
              <strong>Nominatim (OpenStreetMap):</strong> turns an address you
              type into coordinates. Called from our server, so it sees the
              address but not you or your IP.
            </li>
            <li>
              <strong>Mapbox:</strong> drive times and maps. Our server sends
              Mapbox coordinates, never your account, to compute drive times.
              The results map loads its tiles from Mapbox (or OpenStreetMap)
              directly from your device, so that service sees your IP address
              and the area of the map you&rsquo;re viewing.
            </li>
            <li>
              <strong>Visual Crossing:</strong> weather climate normals. Called
              server-side with campground coordinates only. Never sees user
              identity.
            </li>
            <li>
              <strong>Apple Push Notification service:</strong> delivers alerts
              to the Campable iPhone app. Sees the device token and the alert
              text (campground, dates, site), not your account.
            </li>
            <li>
              <strong>Your browser&rsquo;s push service</strong> (Apple, Google
              or Mozilla, depending on your browser): delivers web alerts. Sees
              the push subscription and an encrypted alert.
            </li>
            <li>
              <strong>ntfy and Pushover:</strong> only for a watch set up to alert
              an ntfy topic or a Pushover key. They see that topic or key and the
              alert text.
            </li>
            <li>
              <strong>Cloudflare:</strong> DNS and TLS for campable.co, which both
              the website and the app talk to. Sees standard HTTP request
              metadata.
            </li>
            <li>
              <strong>Fly.io:</strong> application hosting in the US. Holds the
              running application, its database and its server logs.
            </li>
            <li>
              <strong>GitHub:</strong> stores encrypted weekly backups of our
              database. GitHub can&rsquo;t read them.
            </li>
            <li>
              <strong>Google Fonts:</strong> our public campground pages on the
              website load a font from Google, which sees your IP address. The
              app and the rest of the website don&rsquo;t.
            </li>
          </ul>
        </section>

        <section className="legal-section" aria-labelledby="dont-heading">
          <h2 id="dont-heading">What we don&rsquo;t do</h2>
          <p>
            We don&rsquo;t run advertising, use advertising identifiers, or
            share your data with data brokers, and we don&rsquo;t sell or rent
            your data to anyone. The iPhone app doesn&rsquo;t track you as
            Apple defines it, so it never asks for tracking permission.
            Campable reads your location only when you ask it to. Social login
            providers (Google, Apple) are not wired in yet. When that lands,
            this section will list what each provider sees.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="retention-heading">
          <h2 id="retention-heading">Retention</h2>
          <p>
            Account data lives until you delete your account. Deleting it
            removes your account, watches, trips, search history and alert
            registrations from our database straight away, deletes your
            Supabase sign-in, and asks PostHog to delete your analytics and
            replays. Encrypted database backups age out within 90 days. We
            keep our copy of Stripe&rsquo;s billing events, and Stripe keeps
            billing records, per tax and audit requirements (up to 7 years).
            Session replays are deleted after 30 days. Other analytics events
            stay in PostHog until we or you delete them, for at most 7 years.
            Fly.io keeps server logs for a limited time.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="rights-heading">
          <h2 id="rights-heading">Your rights</h2>
          <p>
            Under GDPR (EU/UK) and CCPA (California) you have the right to
            access, correct, delete, or export your data, and to object to
            certain processing. Email{" "}
            <a href="mailto:hello@campable.co">hello@campable.co</a>{" "}
            and we&rsquo;ll act on it within 30 days. You can also delete your
            account yourself, on the web or in the app, from the account menu.
            Deleting your account cancels a Pro subscription immediately, with
            no refund for the rest of the billing period.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="cookies-heading">
          <h2 id="cookies-heading">Cookies and analytics</h2>
          <p>
            On the web we use first-party storage only: your sign-in session, a
            cookie that keeps watches you make before signing in, and
            PostHog&rsquo;s analytics ID. In the app, the same things are
            kept on your phone. We use no third-party advertising cookies. An
            EU consent banner is not yet implemented; we plan to add one once
            EU traffic exceeds 5% of total. In the meantime you can opt out
            here, on this device, at any time:
          </p>
          <AnalyticsOptOut />
          <p>
            Opting out stops analytics and session replay from this browser or
            this app. It&rsquo;s stored on the device, so you&rsquo;ll need to set
            it on each device you use, and it doesn&rsquo;t stop the few events
            our server records itself. To have your account excluded everywhere,
            email us.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="children-heading">
          <h2 id="children-heading">Children</h2>
          <p>
            Campable is not directed at people under 13, and we do not
            knowingly collect their data.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="changes-heading">
          <h2 id="changes-heading">Changes</h2>
          <p>
            Material changes to this policy will be announced in-app and by
            email to active subscribers. Minor edits (wording,
            clarifications) are made silently and reflected in the
            &ldquo;Last updated&rdquo; date at the top.
          </p>
        </section>

        <section className="legal-section" aria-labelledby="contact-heading">
          <h2 id="contact-heading">Contact</h2>
          <p>
            Privacy questions or data requests:{" "}
            <a href="mailto:hello@campable.co">hello@campable.co</a>.
            Replies come from a real human.
          </p>
        </section>
      </div>
    </>
  );
}
