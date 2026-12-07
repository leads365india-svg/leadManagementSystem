import { Suspense } from "react"
import SupportClient from "./support-client"

export const metadata = {
  title: "Support Center",
  description: "Submit a support request directly to our team",
}

export default function PublicSupportPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <SupportClient />
    </Suspense>
  )
}
