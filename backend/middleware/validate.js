const { ZodError } = require('zod');
const { badRequest } = require('../utils/errors');

/** Validate request parts against Zod schemas: validate({ body, params, query }). */
function validate(schemas) {
  return (req, res, next) => {
    try {
      for (const part of ['params', 'query', 'body']) {
        if (!schemas[part]) continue;
        const parsed = schemas[part].parse(req[part]);
        // req.query is a getter in Express 5, so store parsed values on res.locals.
        if (part === 'query') res.locals.query = parsed;
        else if (part === 'params') res.locals.params = parsed;
        else req.body = parsed;
      }
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        const details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
        next(badRequest('Validation failed', details));
      } else {
        next(err);
      }
    }
  };
}

module.exports = { validate };
