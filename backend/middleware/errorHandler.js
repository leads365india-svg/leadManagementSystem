const errorHandler = (err, req, res, next) => {
  console.error("Error:", err)

  // Mongoose validation error
  if (err.name === "ValidationError") {
    const validationErrors = Object.values(err.errors).map((error) => error.message)
    return res.status(400).json({
      success: false,
      error: validationErrors.join(", "),
    })
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    return res.status(400).json({
      success: false,
      error: "Duplicate field value entered",
    })
  }

  // Mongoose cast error
  if (err.name === "CastError") {
    return res.status(400).json({
      success: false,
      error: "Invalid ID format",
    })
  }

  // Multer upload errors (file size / field limits)
  if (err.name === "MulterError") {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        code: "LIMIT_FILE_SIZE",
        error: "Uploaded file exceeds maximum allowed size limit.",
      })
    }
    return res.status(400).json({
      success: false,
      code: err.code || "UPLOAD_ERROR",
      error: err.message || "Invalid file upload request.",
    })
  }

  // Unsupported MIME type or invalid upload filter errors
  if (
    err.statusCode === 415 ||
    err.status === 415 ||
    err.code === "INVALID_FILE_TYPE" ||
    err.code === "UNSUPPORTED_MEDIA_TYPE" ||
    /unsupported file type|invalid file type|invalid mime|only .* files are allowed/i.test(String(err.message || ""))
  ) {
    return res.status(415).json({
      success: false,
      code: err.code || "UNSUPPORTED_MEDIA_TYPE",
      error: err.message || "Unsupported file media type.",
    })
  }

  // Explicit 4xx HTTP errors thrown by middlewares/controllers
  if (Number.isInteger(err.statusCode || err.status) && (err.statusCode || err.status) >= 400 && (err.statusCode || err.status) < 500) {
    return res.status(err.statusCode || err.status).json({
      success: false,
      code: err.code || undefined,
      error: err.message || "Request failed",
    })
  }

  // Default error
  res.status(500).json({
    success: false,
    error: "Internal server error",
  })
}

const notFound = (req, res) => {
  res.status(404).json({
    success: false,
    error: `Route ${req.originalUrl} not found`,
  })
}

module.exports = {
  errorHandler,
  notFound,
}
