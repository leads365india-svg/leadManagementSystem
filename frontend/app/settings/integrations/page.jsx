import LeadFeedsClient from "../lead-feeds/lead-feeds-client"

export const metadata = {
  title: "Lead Feeds & Integration Center | LeadFlow CRM",
  description:
    "Connect website webhooks, IndiaMART, Meta Ads, Google Lead Forms, Justdial, 99acres, Housing.com, and Yellow Pages directly into CRM",
}

export default function IntegrationsPage() {
  return <LeadFeedsClient />
}
