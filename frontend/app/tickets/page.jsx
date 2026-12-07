import { Suspense } from "react"
import TicketsClient from "./tickets-client"

export const metadata = {
  title: "Support Tickets | LeadFlow CRM",
  description: "Track customer issues, SLA targets, and support ticket conversations",
}

export default function TicketsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <TicketsClient />
    </Suspense>
  )
}
