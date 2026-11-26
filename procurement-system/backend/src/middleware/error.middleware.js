// Last-resort error handler. Client errors (status < 500) keep their message; anything
// else is logged here and answered with a generic message, so database details, file
// paths and stack traces never reach the browser.
const PRISMA = {
  P2002: [409, 'This record already exists'],
  P2003: [400, 'A linked record was not found'],
  P2025: [404, 'Record not found'],
};

const errorMiddleware = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Malformed JSON body or one over the size limit (body-parser sets status/type).
  if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Request body is not valid JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Request is too large' });

  const mapped = PRISMA[err.code];
  if (mapped) return res.status(mapped[0]).json({ success: false, message: mapped[1] });
  // Prisma validation errors come from bad input values (wrong type, out of range).
  if (err.name === 'PrismaClientValidationError') {
    console.error('[ERROR] validation', req.method, req.originalUrl, err.message.split('\n').slice(-2).join(' '));
    return res.status(400).json({ success: false, message: 'Some values in the request are not valid' });
  }

  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status < 500) return res.status(status).json({ success: false, message: err.message || 'Bad request' });

  console.error('[ERROR]', req.method, req.originalUrl, err.stack || err.message);
  return res.status(status).json({ success: false, message: 'Something went wrong on the server. Please try again.' });
};
module.exports = { errorMiddleware };
