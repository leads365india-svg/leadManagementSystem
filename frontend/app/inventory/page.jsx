import { Suspense } from "react"
import InventoryClient from "./inventory-client"

export const metadata = {
  title: "Inventory & Billing | LeadFlow CRM",
  description:
    "Manage products, warehouse stock ledger, vendors, purchase orders, sales orders & GST tax invoices",
}

export default function InventoryPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <InventoryClient />
    </Suspense>
  )
}
