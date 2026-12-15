import Link from "next/link"

export const metadata = {
  title: "User Data Deletion Instructions | Leads 365 by Chonexa Technologies",
  description:
    "How prospective leads and connected businesses can request deletion of personal data or disconnect Facebook Pages from Leads 365, operated by Chonexa Technologies.",
}

export default function DataDeletionPage() {
  return (
    <main className="min-h-screen bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-8 sm:p-10 space-y-8 text-slate-700">
        <header className="border-b border-slate-200 pb-6 space-y-2">
          <div className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            Data Rights &amp; Erasure
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            User Data Deletion Instructions — Leads 365
          </h1>
          <p className="text-xs text-slate-500">
            Leads 365 is a product operated by Chonexa Technologies (
            <a
              href="https://amazingit.in"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 font-semibold hover:underline"
            >
              https://amazingit.in
            </a>
            ). Applicable to Meta (Facebook &amp; Instagram) Lead Ads submissions and Leads 365 CRM workspaces.
          </p>
        </header>

        <section className="space-y-3 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">
            1. For Prospective Customers / Leads (Requesting Personal Data Deletion)
          </h2>
          <p>
            <strong>Leads 365 is a product operated by Chonexa Technologies.</strong> If you submitted your
            contact information through a Facebook or Instagram Lead Ad connected to a business using Leads 365
            and would like your personal data removed, please submit a deletion request by email:
          </p>
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div>
              <strong>Send an email to:</strong>{" "}
              <a href="mailto:info@amazingit.in" className="text-blue-600 font-semibold hover:underline">
                info@amazingit.in
              </a>
            </div>
            <div>
              <strong>Phone Support:</strong>{" "}
              <a href="tel:+917791910007" className="text-blue-600 font-semibold hover:underline">
                +91 7791910007
              </a>
            </div>
            <div>
              <strong>Subject line:</strong> <code className="font-mono">Data Deletion Request — Meta Lead Ads</code>
            </div>
            <div>
              <strong>Include:</strong> The phone number and/or email address you submitted on the Facebook or
              Instagram Lead Ad form (and, if known, the name of the business whose ad you responded to) so we can
              locate and erase the matching record.
            </div>
          </div>
          <p>
            <strong>Deletion SLA:</strong> Once verified, Leads 365 coordinates with the relevant Business
            Customer workspace and permanently deletes your personal data (including raw webhook snapshots)
            within <strong>30 calendar days</strong>, sending you a written confirmation upon completion.
          </p>
        </section>

        <section className="space-y-3 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">
            2. For Businesses (Disconnecting Your Facebook Page &amp; Deleting Workspace Data)
          </h2>
          <ol className="list-decimal pl-5 space-y-2">
            <li>
              <strong>Disconnect Your Facebook Page Immediately:</strong> Sign in as a Tenant Admin / Owner,
              open <strong>Settings &rarr; Integrations &rarr; Meta Lead Ads</strong>, and click{" "}
              <strong>Disconnect</strong> next to the connected Page. Leads 365 immediately unsubscribes the
              Page from `leadgen` webhooks and permanently deletes your encrypted Page Access Token from our
              database.
            </li>
            <li>
              <strong>Revoke App Access from Facebook (Optional):</strong> You may also revoke Leads 365&apos;s
              permissions at any time from your Facebook Business Integrations settings or Meta Business
              Settings &rarr; Leads Access.
            </li>
            <li>
              <strong>Full Workspace Data Deletion:</strong> To request permanent deletion of your entire Leads
              365 workspace, leads, and historical logs, email{" "}
              <a href="mailto:info@amazingit.in" className="text-blue-600 font-semibold hover:underline">
                info@amazingit.in
              </a>{" "}
              from your registered Tenant Admin email address with your Organization Name / Account ID. Full
              workspace erasure is completed within <strong>30 calendar days</strong>.
            </li>
          </ol>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">
            3. Operator &amp; Grievance Contact Details
          </h2>
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div>
              <strong>Legal Operator:</strong> Leads 365 is a product operated by Chonexa Technologies.
            </div>
            <div>
              <strong>Email:</strong>{" "}
              <a href="mailto:info@amazingit.in" className="text-blue-600 font-semibold hover:underline">
                info@amazingit.in
              </a>
            </div>
            <div>
              <strong>Phone:</strong>{" "}
              <a href="tel:+917791910007" className="text-blue-600 font-semibold hover:underline">
                +91 7791910007
              </a>
            </div>
            <div>
              <strong>Website:</strong>{" "}
              <a
                href="https://amazingit.in"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 font-semibold hover:underline"
              >
                https://amazingit.in
              </a>
            </div>
            <div>
              <strong>Registered Address:</strong> 31 Shyam Vatika, Chatrashal Nagar, Nandpuri, Shahid Ki Mori,
              Malviya Nagar, Jaipur, Rajasthan 302017, India
            </div>
          </div>
        </section>

        <footer className="pt-4 border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between flex-wrap gap-2">
          <span>
            Leads 365 is a product operated by Chonexa Technologies (
            <a
              href="https://amazingit.in"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 font-semibold hover:underline"
            >
              https://amazingit.in
            </a>
            )
          </span>
          <Link href="/privacy" className="text-blue-600 font-semibold hover:underline">
            View Privacy Policy &rarr;
          </Link>
        </footer>
      </div>
    </main>
  )
}
