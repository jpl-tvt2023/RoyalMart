const jwt = require('jsonwebtoken');
const { JWT_ACCESS_SECRET } = require('../config/env');
const { accessOf } = require('../services/permissions');

const SESSION_ENDED = 'Your session has ended. Please sign in again.';

// Verifies the access token, then reads the user's access LIVE (111): their
// roles, whether they are still active, and the pages they hold. So a role or
// permission change, or a deactivation, applies within seconds -- not when
// the 15-minute token next refreshes. Cached per process for a few seconds
// (services/permissions.js#accessOf).
//
// req.user = { id, username, name, roles, isAdmin, pages }
module.exports = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No token provided' });
  }
  const token = authHeader.slice(7);
  let payload;
  try {
    payload = jwt.verify(token, JWT_ACCESS_SECRET);
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
  try {
    const access = await accessOf(payload.id);
    if (!access.exists || !access.active) {
      return res.status(401).json({ message: SESSION_ENDED, code: 'SESSION_ENDED' });
    }
    req.user = {
      id: access.id,
      username: access.username,
      name: access.name,
      roles: access.roles,
      isAdmin: access.isAdmin,
      pages: access.pages,
    };
    next();
  } catch (err) { next(err); }
};

module.exports.SESSION_ENDED = SESSION_ENDED;
