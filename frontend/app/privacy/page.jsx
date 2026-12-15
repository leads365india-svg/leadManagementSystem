import Link from "next/link"

export const metadata = {
  title: "Privacy Policy | Leads 365 by Chonexa Technologies",
  description:
    "Privacy Policy for Leads 365 CRM (operated by Chonexa Technologies), including Meta (Facebook & Instagram) Lead Ads data processing, security, retention, and Indian DPDP Act compliance.",
}

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-8 sm:p-10 space-y-8 text-slate-700">
        <header className="border-b border-slate-200 pb-6 space-y-2">
          <div className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            Legal &amp; Compliance
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            Privacy Policy — Leads 365
          </h1>
          <p className="text-xs text-slate-500">
            Effective Date: December 2026 &bull; Leads 365 is a product operated by Chonexa Technologies.
          </p>
        </header>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">1. Company &amp; Product Identity</h2>
          <p>
            <strong>Leads 365 is a product operated by Chonexa Technologies.</strong> (&ldquo;we&rdquo;,
            &ldquo;our&rdquo;, or &ldquo;us&rdquo;). We operate a multi-tenant Customer Relationship Management
            (CRM) platform that enables businesses (&ldquo;Business Customers&rdquo; or &ldquo;Tenants&rdquo;)
            to capture, organize, and respond to sales inquiries submitted across web forms, directories, and
            Meta (Facebook &amp; Instagram) Lead Ads. Learn more about our parent organization at{" "}
            <a
              href="https://amazingit.in"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 font-semibold hover:underline"
            >
              https://amazingit.in
            </a>
            .
          </p>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">2. Meta Lead Ads Data We Collect</h2>
          <p>
            When a Business Customer connects their Facebook Page or Instagram Business account to Leads 365,
            we receive only the lead submission data explicitly submitted by prospective customers via Meta
            Instant Forms, along with campaign attribution metadata provided by Meta Graph API:
          </p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Contact details submitted on the form (e.g., full name, email address, phone number, city).</li>
            <li>Custom form question responses submitted by the prospective customer.</li>
            <li>Campaign and ad attribution metadata (Page ID, Form ID, Campaign ID/Name, Ad Set ID/Name, Ad ID/Name, platform indicator `fb`/`ig`, and submission timestamp).</li>
            <li>Encrypted Page Access Tokens authorized by the Business Customer&apos;s administrator to retrieve leads on their behalf.</li>
          </ul>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">3. Purpose of Processing</h2>
          <p>
            Leads 365 processes Meta Lead Ads data strictly as a CRM service provider / data processor on behalf
            of the connected Business Customer so that the Business Customer&apos;s authorized sales team can
            manage inquiries, assign follow-ups, track campaign ROI, and communicate with leads who requested
            information.
          </p>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">4. Strict Tenant Isolation, No Sale of Data &amp; Sub-Processors</h2>
          <p>
            Every Business Customer operates in an isolated tenant partition enforced at the database, API, and
            authentication layers. Data submitted to one business&apos;s Facebook Page is never shared with,
            visible to, or combined with any other business on Leads 365.
          </p>
          <p>
            <strong>We do not sell, rent, or broker lead data or Meta Platform Data to any third party.</strong>{" "}
            We use vetted cloud infrastructure sub-processors solely to host and operate the CRM platform
            (including MongoDB Atlas for database storage, Render and Vercel for application hosting, and Meta
            Graph API for lead retrieval).
          </p>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">5. Security &amp; Data Retention</h2>
          <ul className="list-disc pl-5 space-y-1">
            <li>
              <strong>Token Encryption:</strong> All Meta Page Access Tokens are encrypted at rest using
              AES-256-GCM authenticated encryption and are never exposed in logs or client responses.
            </li>
            <li>
              <strong>Transport &amp; Webhook Security:</strong> All traffic uses TLS/HTTPS, and incoming Meta
              webhooks are cryptographically verified using HMAC-SHA256 (`x-hub-signature-256`).
            </li>
            <li>
              <strong>Raw Payload Retention:</strong> Raw webhook payloads and ingestion logs are retained for
              up to <strong>90 days</strong> for troubleshooting and auditability, after which raw payload
              snapshots are purged or anonymized. CRM lead records remain stored only while the Business
              Customer maintains an active workspace or until a deletion request is fulfilled.
            </li>
          </ul>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">6. Your Rights (Access, Correction &amp; Deletion)</h2>
          <p>
            Individuals whose information was submitted via a Meta Lead Ad connected to Leads 365 have the right
            to request access to, correction of, or erasure of their personal data. To submit a deletion request,
            please visit our{" "}
            <Link href="/data-deletion" className="text-blue-600 font-semibold hover:underline">
              User Data Deletion Instructions
            </Link>{" "}
            page.
          </p>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">7. Meta Platform Data Usage Statement</h2>
          <p>
            Leads 365 accesses and uses Meta Platform Data strictly in accordance with Meta&apos;s Platform Terms
            and Developer Policies. Meta Platform Data is used exclusively to deliver CRM lead management
            functionality to the specific Business Customer that owns the connected Facebook Page and is never
            used for cross-tenant advertising, profiling, or unauthorized data transfers.
          </p>
        </section>

        <section className="space-y-2.5 text-sm leading-relaxed">
          <h2 className="text-lg font-bold text-slate-900">
            8. Grievance Officer &amp; Contact (Indian IT Rules &amp; DPDP Act)
          </h2>
          <p>
            In accordance with the Information Technology (Reasonable Security Practices and Procedures and
            Sensitive Personal Data or Information) Rules, 2011 and the Digital Personal Data Protection (DPDP)
            Act, 2023, privacy inquiries and grievances may be directed to our Grievance Officer:
          </p>
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div>
              <strong>Legal Operator:</strong> Leads 365 is a product operated by Chonexa Technologies.
            </div>
            <div>
              <strong>Grievance Officer:</strong> Privacy &amp; Compliance Desk, Chonexa Technologies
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
            <div>
              <strong>Response SLA:</strong> Acknowledged within 48 hours and resolved within 30 days.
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
          <Link href="/data-deletion" className="text-blue-600 font-semibold hover:underline">
            User Data Deletion &rarr;
          </Link>
        </footer>
      </div>
    </main>
  )
}
