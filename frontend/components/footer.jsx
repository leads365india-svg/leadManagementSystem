"use client"

import { usePathname } from "next/navigation"
import { isPublicCompliancePath } from "@/lib/domain"

export default function Footer() {
  const pathname = usePathname()
  if (
    pathname === "/" ||
    pathname === "/support" ||
    pathname?.startsWith("/support/") ||
    isPublicCompliancePath(pathname) ||
    pathname?.startsWith("/super-admin") ||
    pathname?.startsWith("/portal") ||
    pathname === "/login"
  ) {
    return null
  }
  return null
}
