import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requireAuth, requireRole } from "../middleware/requireAuth.js";
import { canAccessAthlete, isCoachOfAthlete } from "../lib/authz.js";
import { computeReadinessBreakdown } from "../lib/scoring.js";
import { getDataPhase } from "../lib/math.js";
import { groupByDay, localDayKey } from "../lib/date.js";
import { pushEnabled, trySendPush } from "../lib/push.js";

export const athletesRouter = Router();

athletesRouter.use(requireAuth);

athletesRouter.get("/:id", async (req, res) => {
  if (!(await canAccessAthlete(req.user!, req.params.id))) {
    return res.status(403).json({ error: "Not your athlete" });
  }
  const athlete = await prisma.athlete.findUnique({
    where: { id: req.params.id },
    include: {
      squad: true,
      injuries: { orderBy: { startDate: "desc" } },
    },
  });
  if (!athlete) return res.status(404).json({ error: "Athlete not found" });
  res.json(athlete);
});

// Removes an athlete from the active roster -- for someone who's stopped
// running with the team (graduated, quit, transferred). Deliberately
// NOT an account deletion: the User/Athlete rows and every check-in, run,
// readiness score, injury, and note stay exactly as they are, untouched
// -- only the roster link goes away. Re-inviting or re-approving them
// later (a new CoachAthlete row) picks their full history back up
// immediately, nothing was ever lost.
//
// Deletes EVERY CoachAthlete row for this athlete, not just the calling
// coach's own -- necessary because of how shared-school visibility
// actually works (see lib/authz.ts's getSchoolAthleteIds): any coach at
// the athlete's school sees them the moment *any* coach there has a
// CoachAthlete row for them, regardless of whose row it is. Leaving even
// one other coach's row in place would mean the athlete never actually
// disappears from the shared roster this action is meant to clean up.
//
// Any coach who can currently see this athlete may do this -- the same
// isCoachOfAthlete check every other coach-facing athlete route already
// uses, not narrowed to "only the coach who originally added them" (that
// concept doesn't really exist here: CoachAthlete is many-to-many, and
// invites can come from any coach at a school).
athletesRouter.delete("/:id/roster", requireRole("COACH"), async (req, res) => {
  const athleteId = req.params.id;
  if (!(await isCoachOfAthlete(req.user!.sub, athleteId))) {
    return res.status(403).json({ error: "Not your athlete" });
  }
  const athlete = await prisma.athlete.findUnique({ where: { id: athleteId }, select: { id: true } });
  if (!athlete) return res.status(404).json({ error: "Athlete not found" });

  await prisma.coachAthlete.deleteMany({ where: { athleteId } });
  res.json({ removed: true });
});

// A one-off, coach-initiated push -- "I noticed this specific kid hasn't
// checked in, give them a nudge right now" -- distinct from the
// automatic daily reminder (lib/pushReminder.ts, still runs once a day
// at 4pm Central for everyone who hasn't checked in). Reuses the exact
// same "hasn't checked in yet today" gate so a coach can't nudge someone
// who's already done it, and the same trySendPush/prune-on-"gone"
// pattern as the daily job.
athletesRouter.post("/:id/nudge", requireRole("COACH"), async (req, res) => {
  const athleteId = req.params.id;
  if (!(await isCoachOfAthlete(req.user!.sub, athleteId))) {
    return res.status(403).json({ error: "Not your athlete" });
  }
  if (!pushEnabled) {
    return res.status(503).json({ error: "Push notifications aren't configured" });
  }

  const athlete = await prisma.athlete.findUnique({
    where: { id: athleteId },
    select: { user: { select: { pushSubscriptions: true } } },
  });
  if (!athlete) return res.status(404).json({ error: "Athlete not found" });

  // localDayKey, not dayKey -- see lib/pushReminder.ts's own comment on
  // this exact same check, which this route intentionally mirrors.
  const today = localDayKey(new Date());
  const checkedInToday = await prisma.wellnessEntry.findUnique({ where: { athleteId_day: { athleteId, day: today } } });
  if (checkedInToday) {
    return res.status(400).json({ error: "This athlete already checked in today" });
  }

  const subs = athlete.user?.pushSubscriptions ?? [];
  if (subs.length === 0) {
    return res.status(400).json({ error: "No device registered for push notifications for this athlete" });
  }

  let sent = 0;
  let pruned = 0;
  for (const sub of subs) {
    const result = await trySendPush(sub, {
      title: "Check-in nudge from your coach",
      body: "Your coach noticed you haven't logged today's check-in yet -- takes less than a minute.",
      url: "/checkin",
    });
    if (result === "sent") sent++;
    if (result === "gone") {
      await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
      pruned++;
    }
  }
  res.json({ sent, pruned });
});

athletesRouter.get("/:id/readiness-history", async (req, res) => {
  if (!(await canAccessAthlete(req.user!, req.params.id))) {
    return res.status(403).json({ error: "Not your athlete" });
  }
  const scores = await prisma.readinessScore.findMany({
    where: { athleteId: req.params.id },
    orderBy: [{ year: "asc" }, { week: "asc" }],
  });
  res.json(scores);
});

// Section 1 ("Stats"): season-to-date totals/averages + chart series --
// always meaningful from session 1, so no lookback window and no
// phase-gating, unlike the readiness pipeline itself. Section 2
// ("Workload"): the exact same acute/chronic/ACWR/risk numbers the
// readiness pipeline already computes (lib/scoring.ts), just surfaced as
// raw numbers instead of only the final rounded status -- no new math --
// plus a display-confidence phase (lib/math.ts getDataPhase) so the
// coach doesn't put weight on ACWR/risk before there's enough history
// for them to mean anything.
athletesRouter.get("/:id/stats", async (req, res) => {
  const athleteId = req.params.id;
  if (!(await canAccessAthlete(req.user!, athleteId))) {
    return res.status(403).json({ error: "Not your athlete" });
  }

  const [loads, breakdown] = await Promise.all([
    prisma.trainingLoad.findMany({ where: { athleteId }, orderBy: { date: "asc" } }),
    computeReadinessBreakdown(athleteId),
  ]);

  // Strength/cross-training days can be logged with no distance -- they
  // still count as a session (sessionCount, avgRpe) but are excluded from
  // anything distance/pace-based, same as the readiness pipeline already
  // excludes them from effort-cost.
  const distanceLoads = loads.filter((l): l is typeof l & { distanceMiles: number } => l.distanceMiles != null);
  const totalDistanceMiles = distanceLoads.reduce((sum, l) => sum + l.distanceMiles, 0);
  const totalDurationOverDistance = distanceLoads.reduce((sum, l) => sum + l.durationMin, 0);
  const avgPaceMinPerMile = totalDistanceMiles > 0 ? totalDurationOverDistance / totalDistanceMiles : null;

  // Duration-weighted, not a flat mean of each run's own rpe -- a flat
  // mean treats a 15-minute recovery jog at RPE 2 the same as a 90-minute
  // tempo run at RPE 8, which understates how hard the athlete's actual
  // training time skewed. Weighting by duration is also just the same
  // idea avgPaceMinPerMile above already applies (total time over total
  // distance, not an average of each run's own pace), and it matches how
  // this app already treats effort elsewhere -- `load = rpe * duration`
  // is the exact session-load formula the readiness pipeline itself uses
  // (see lib/scoring.ts's effortCost). Every TrainingLoad row has a
  // duration (unlike distance, which strength/cross-training days can
  // omit), so this still covers every session, not just the runs with
  // a logged distance.
  const totalDurationMin = loads.reduce((sum, l) => sum + l.durationMin, 0);
  const totalRpeDurationMin = loads.reduce((sum, l) => sum + l.rpe * l.durationMin, 0);
  const avgRpe = totalDurationMin > 0 ? totalRpeDurationMin / totalDurationMin : null;

  const weekAgo = new Date(Date.now() - 7 * 86400000);
  const weeklyDistanceMiles = distanceLoads
    .filter((l) => l.date >= weekAgo)
    .reduce((sum, l) => sum + l.distanceMiles, 0);

  const phase = getDataPhase(breakdown.daysOfHistory);

  res.json({
    stats: {
      totalDistanceMiles,
      avgPaceMinPerMile,
      weeklyDistanceMiles,
      sessionCount: loads.length,
      avgRpe,
      // Deliberately no avgSleep/avgEnergy/sleepSeries/energySeries here --
      // unlike RPE or distance, those are the athlete's own 1-5 subjective
      // check-in self-ratings, not a real measurement. Averaging a Likert
      // scale into "4.2/5" implies a precision that isn't there, and it's
      // a lossier view of the same data than the day-by-day "Check-in
      // history" table already shown lower in the detail drawer (every
      // day's real sleep/energy/mood/motivation/soreness, color-coded) --
      // so that table is the only place a coach sees these numbers.
      // One point per calendar day, not one per logged run -- a two-a-day
      // still gets logged as two separate TrainingLoad rows (real workouts
      // worth keeping individually visible elsewhere), but the trend
      // itself rolls that day up: summed distance, a true weighted pace
      // (total duration / total distance for the day, not an average of
      // each run's own pace), and a duration-weighted RPE across every
      // session logged that day (including distance-less strength work,
      // same rows rpeSeries already included one-row-at-a-time before) --
      // same reasoning as the season-long avgRpe above, so a light
      // 15-minute shakeout and a hard 90-minute tempo run logged the same
      // day don't just average out to "medium".
      distanceSeries: groupByDay(distanceLoads, (l) => l.date).map(({ day, items }) => ({
        date: day,
        distanceMiles: items.reduce((sum, l) => sum + l.distanceMiles, 0),
      })),
      rpeSeries: groupByDay(loads, (l) => l.date).map(({ day, items }) => ({
        date: day,
        rpe: items.reduce((sum, l) => sum + l.rpe * l.durationMin, 0) / items.reduce((sum, l) => sum + l.durationMin, 0),
      })),
      paceSeries: groupByDay(distanceLoads, (l) => l.date).map(({ day, items }) => ({
        date: day,
        paceMinPerMile: items.reduce((sum, l) => sum + l.durationMin, 0) / items.reduce((sum, l) => sum + l.distanceMiles, 0),
      })),
    },
    workload: {
      daysTracked: breakdown.daysOfHistory,
      phase: phase.phase,
      acuteReady: phase.acuteReady,
      chronicReady: phase.chronicReady,
      acuteLoad: breakdown.acuteLoad,
      chronicLoad: breakdown.chronicLoad,
      acwr: breakdown.acwr,
      risk: breakdown.risk,
      status: breakdown.status,
      notes: breakdown.notes,
    },
  });
});
