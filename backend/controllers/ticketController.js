const ticketService = require("../services/ticketService")
const { getEffectiveTenant } = require("../middleware/tenantContext")

function resolveRequestScope(req, { allowEmptySuperAdmin = false } = {}) {
  const { tenantId: effectiveTenantId, isSuperAdmin } = getEffectiveTenant(req)

  if (!req.user || (!effectiveTenantId && !isSuperAdmin)) {
    return { errorStatus: 401, errorMessage: "Authentication required to access support tickets." }
  }

  const requestedTenantId =
    (typeof req.query?.tenantId === "string" && req.query.tenantId.trim()) ||
    (typeof req.body?.tenantId === "string" && req.body.tenantId.trim()) ||
    null

  if (!isSuperAdmin && requestedTenantId && requestedTenantId !== effectiveTenantId) {
    return { errorStatus: 403, errorMessage: "Access denied. Cross-tenant access is prohibited." }
  }

  if (isSuperAdmin && !effectiveTenantId) {
    if (allowEmptySuperAdmin) {
      return { emptySuperAdmin: true, tenantId: null, workspaceId: null, isSuperAdmin: true }
    }
    return { errorStatus: 400, errorMessage: "Tenant context is required." }
  }

  return {
    tenantId: effectiveTenantId,
    workspaceId: req.tenantContext?.workspaceId || null,
    isSuperAdmin,
  }
}

function handleControllerError(res, error, fallbackMessage) {
  const statusCode = error?.statusCode || error?.status || 500
  if (statusCode >= 500) {
    console.error(`${fallbackMessage}:`, error)
  }
  return res.status(statusCode).json({
    success: false,
    error: statusCode >= 500 ? fallbackMessage : error.message,
    ...(error?.code ? { code: error.code } : {}),
  })
}

const getTicketStats = async (req, res) => {
  try {
    const scope = resolveRequestScope(req, { allowEmptySuperAdmin: true })
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }
    if (scope.emptySuperAdmin) {
      return res.status(200).json({
        success: true,
        data: {
          total: 0,
          open: 0,
          in_progress: 0,
          waiting_customer: 0,
          resolved: 0,
          closed: 0,
          overdue: 0,
          resolvedToday: 0,
        },
      })
    }

    const stats = await ticketService.getTicketStats({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
    })

    return res.status(200).json({
      success: true,
      data: stats,
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error fetching ticket statistics")
  }
}

const listTickets = async (req, res) => {
  try {
    const scope = resolveRequestScope(req, { allowEmptySuperAdmin: true })
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }
    if (scope.emptySuperAdmin) {
      const page = Math.max(1, parseInt(req.query?.page, 10) || 1)
      const limit = Math.max(1, Math.min(100, parseInt(req.query?.limit, 10) || 20))
      const emptyPagination = { page, limit, total: 0, totalPages: 0 }
      return res.status(200).json({
        success: true,
        data: { tickets: [], pagination: emptyPagination },
        tickets: [],
        pagination: emptyPagination,
      })
    }

    const result = await ticketService.listTickets({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      query: req.query || {},
    })

    return res.status(200).json({
      success: true,
      data: {
        tickets: result.tickets,
        pagination: result.pagination,
      },
      tickets: result.tickets,
      pagination: result.pagination,
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error fetching support tickets")
  }
}

const createTicket = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const ticket = await ticketService.createTicket({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      payload: req.body || {},
      req,
    })

    return res.status(201).json({
      success: true,
      data: ticket,
      message: `Support ticket ${ticket.ticketNumber} created successfully`,
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error creating support ticket")
  }
}

const getTicketById = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const result = await ticketService.getTicketById({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      ticketId: req.params.id,
    })

    return res.status(200).json({
      success: true,
      data: result,
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error fetching support ticket")
  }
}

const updateTicket = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const updated = await ticketService.updateTicket({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      ticketId: req.params.id,
      updates: req.body || {},
      req,
    })

    return res.status(200).json({
      success: true,
      data: updated,
      message: "Support ticket updated successfully",
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error updating support ticket")
  }
}

const addTicketMessage = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const result = await ticketService.addTicketMessage({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      ticketId: req.params.id,
      payload: req.body || {},
      req,
    })

    return res.status(201).json({
      success: true,
      data: result,
      message: "Ticket message added successfully",
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error adding ticket message")
  }
}

const deleteTicket = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const result = await ticketService.deleteTicket({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      ticketId: req.params.id,
      req,
    })

    return res.status(200).json({
      success: true,
      data: result,
      message: `Support ticket ${result.ticketNumber} deleted successfully`,
    })
  } catch (error) {
    return handleControllerError(res, error, "Internal server error deleting support ticket")
  }
}

const getPublicSupportConfig = async (req, res) => {
  try {
    const resolved = await ticketService.resolvePublicSupportTenant({
      host: req.headers?.host || "",
      forwardedHost: req.headers?.["x-forwarded-host"] || "",
      origin: req.headers?.origin || req.headers?.referer || "",
      tenantSlug: req.query?.tenantSlug || req.query?.slug || req.query?.tenant || "",
      workspaceSlug: req.query?.workspace || req.query?.ws || "",
    })

    if (!resolved) {
      return res.status(404).json({
        success: false,
        message: "Support portal not found",
      })
    }

    return res.status(200).json({
      success: true,
      data: resolved.branding,
    })
  } catch (error) {
    return handleControllerError(res, error, "Unable to load support portal configuration")
  }
}

const createPublicTicket = async (req, res) => {
  try {
    const result = await ticketService.createPublicSupportTicket({
      host: req.headers?.host || "",
      forwardedHost: req.headers?.["x-forwarded-host"] || "",
      origin: req.headers?.origin || req.headers?.referer || "",
      body: req.body || {},
      req,
    })

    if (result?.honeypotTriggered) {
      return res.status(200).json({
        success: true,
        message: result.message,
      })
    }

    return res.status(201).json({
      success: true,
      ticketNumber: result.ticketNumber,
      message: result.message,
    })
  } catch (error) {
    if (error?.statusCode === 404 || error?.status === 404) {
      return res.status(404).json({
        success: false,
        message: error.message || "Support portal not found",
      })
    }
    return handleControllerError(res, error, "Unable to submit support request")
  }
}

module.exports = {
  getTicketStats,
  listTickets,
  createTicket,
  getTicketById,
  updateTicket,
  addTicketMessage,
  deleteTicket,
  getPublicSupportConfig,
  createPublicTicket,
}
