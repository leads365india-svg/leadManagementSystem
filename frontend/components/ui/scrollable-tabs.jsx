"use client"

import React, { useCallback, useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

/**
 * Reusable horizontal tab strip with:
 * - Touch swipe & hidden scrollbar on mobile (< md)
 * - Thin desktop scrollbar (.thin-scrollbar), smooth horizontal wheel scrolling,
 *   and dynamic < / > scroll chevron buttons on desktop (md+) whenever tabs overflow
 */
export function ScrollableTabs({
  children,
  className = "",
  scrollClassName = "",
  ariaLabel = "Tab navigation",
  scrollStep = 220,
}) {
  const scrollerRef = useRef(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  const updateScrollIndicators = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const { scrollLeft, scrollWidth, clientWidth } = el
    const hasOverflow = scrollWidth - clientWidth > 2
    setCanScrollLeft(hasOverflow && scrollLeft > 2)
    setCanScrollRight(hasOverflow && scrollLeft + clientWidth < scrollWidth - 2)
  }, [])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return

    const rafId =
      typeof window !== "undefined" ? window.requestAnimationFrame(updateScrollIndicators) : null
    updateScrollIndicators()

    let resizeObserver = null
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(updateScrollIndicators)
      resizeObserver.observe(el)
    }

    window.addEventListener("resize", updateScrollIndicators)

    const handleWheel = (event) => {
      if (el.scrollWidth <= el.clientWidth + 2) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return

      const atStart = el.scrollLeft <= 1
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
      if ((event.deltaY < 0 && atStart) || (event.deltaY > 0 && atEnd)) return

      event.preventDefault()
      el.scrollLeft += event.deltaY
      updateScrollIndicators()
    }

    el.addEventListener("wheel", handleWheel, { passive: false })

    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId)
      }
      if (resizeObserver) {
        resizeObserver.disconnect()
      }
      window.removeEventListener("resize", updateScrollIndicators)
      el.removeEventListener("wheel", handleWheel)
    }
  }, [updateScrollIndicators, children])

  const handleScrollBy = (direction) => {
    const el = scrollerRef.current
    if (!el) return
    const step = Math.max(140, Math.min(scrollStep, Math.round(el.clientWidth * 0.65)))
    el.scrollBy({ left: direction * step, behavior: "smooth" })
  }

  return (
    <div className={`relative group/tabs min-w-0 max-w-full ${className}`}>
      {canScrollLeft && (
        <div className="hidden md:flex items-center absolute left-0 top-0 bottom-1.5 z-10 pl-1 pr-2 pointer-events-none">
          <button
            type="button"
            onClick={() => handleScrollBy(-1)}
            aria-label="Scroll tabs left"
            title="Scroll tabs left"
            className="pointer-events-auto w-6 h-6 rounded-full bg-white/95 backdrop-blur-xs border border-slate-200/90 shadow-sm flex items-center justify-center text-slate-600 hover:text-indigo-600 hover:border-indigo-300 transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div
        ref={scrollerRef}
        role="tablist"
        aria-label={ariaLabel}
        onScroll={updateScrollIndicators}
        className={`flex items-center overflow-x-auto thin-scrollbar scroll-smooth ${
          canScrollLeft ? "md:pl-7" : ""
        } ${canScrollRight ? "md:pr-7" : ""} ${scrollClassName}`}
      >
        {children}
      </div>

      {canScrollRight && (
        <div className="hidden md:flex items-center absolute right-0 top-0 bottom-1.5 z-10 pr-1 pl-2 pointer-events-none">
          <button
            type="button"
            onClick={() => handleScrollBy(1)}
            aria-label="Scroll tabs right"
            title="Scroll tabs right"
            className="pointer-events-auto w-6 h-6 rounded-full bg-white/95 backdrop-blur-xs border border-slate-200/90 shadow-sm flex items-center justify-center text-slate-600 hover:text-indigo-600 hover:border-indigo-300 transition-colors cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
