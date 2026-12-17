import * as sessionService from "../services/sessionService.js";

export async function statisticsHandler(req, res, next) {
  try {
    const rawTz = Number(req.query.tz);
    const tzOffsetMinutes = Number.isFinite(rawTz)
      ? Math.max(-840, Math.min(840, Math.trunc(rawTz)))
      : 0;
    const stats = await sessionService.getStatistics(req.visitor._id, { tzOffsetMinutes });
    res.json({ ok: true, statistics: stats });
  } catch (err) {
    next(err);
  }
}