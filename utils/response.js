const sendSuccess = (res, data = null, message = 'Success', statusCode = 200, meta = null) => {
  const response = { success: true, message };
  if (data !== null) response.data = data;
  if (meta) response.meta = meta;
  return res.status(statusCode).json(response);
};
const sendCreated = (res, data = null, message = 'Created successfully') => sendSuccess(res, data, message, 201);
const sendError = (res, message = 'An error occurred', statusCode = 500, errors = null) => {
  const response = { success: false, message };
  if (errors) response.errors = errors;
  return res.status(statusCode).json(response);
};
const sendUnauthorized = (res, message = 'Unauthorized access') => sendError(res, message, 401);
const sendForbidden = (res, message = 'Forbidden') => sendError(res, message, 403);
const sendNotFound = (res, message = 'Resource not found') => sendError(res, message, 404);
const sendBadRequest = (res, message = 'Bad request', errors = null) => sendError(res, message, 400, errors);
const sendConflict = (res, message = 'Conflict') => sendError(res, message, 409);
const sendTooMany = (res, message = 'Too many requests') => sendError(res, message, 429);
const paginatedResponse = (res, data, total, page, limit, message = 'Success') => {
  const totalPages = Math.ceil(total / limit);
  return sendSuccess(res, data, message, 200, {
    total, page: parseInt(page), limit: parseInt(limit), totalPages,
    hasNextPage: page < totalPages, hasPrevPage: page > 1,
  });
};
module.exports = { sendSuccess, sendCreated, sendError, sendUnauthorized, sendForbidden, sendNotFound, sendBadRequest, sendConflict, sendTooMany, paginatedResponse };
