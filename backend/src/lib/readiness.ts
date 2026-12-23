import type { ReadinessStatus } from "@prisma/client";
import { COMPOSITE_WEIGHTS } from "./math.js";

export const STATUS_LABEL: Record<ReadinessStatus, string> = {
  FRESH: "Fresh",
  EASE_BACK: "Ease back",
  BACK_OFF: "Back off",
  RETURN_PROTOCOL: "Return protocol",
  INJURED: "Injured",
};

export const STATUS_COLOR: Record<ReadinessStatus, string> = {
  FRESH: "#4ea373",
  EASE_BACK: "#d9a53c",
  BACK_OFF: "#cf5236",
  RETURN_PROTOCOL: "#3d9c9c",
  INJURED: "#7a8291",
};

/**
 * An active injury always wins, then a recovering one — an athlete on
 * return-to-run protocol runs slower on purpose, so the load-based score
 * would otherwise wrongly flag them. `scoreBand` should come from
 * `bandForReadiness` in `math.ts` — see docs/math-behind-relay.md §9.
 */
export function resolveStatus(
  scoreBand: "FRESH" | "EASE_BACK" | "BACK_OFF",
  activeInjury: boolean,
  recoveringInjury: boolean
): ReadinessStatus {
  if (activeInjury) return "INJURED";
  if (recoveringInjury) return "RETURN_PROTOCOL";
  return scoreBand;
}

export interface SignalBreakdown {
  zLoad: number | null;
  zEffortCost: number | null;
  zWellDaily: number | null;
}

type DrivingSignal = "load" | "effortCost" | "wellDaily" | null;

/**
 * Which of the three z-scores is actually moving the composite the most
 * for THIS athlete -- weighted by the same COMPOSITE_WEIGHTS the real
 * score uses (see math.ts's `composite`), not raw z magnitude alone, so
 * a huge but low-weight signal can't "win" over a moderate but
 * heavily-weighted one. Only ever names a signal that's actually pushing
 * risk *up* (a positive weighted contribution) -- a factor pulling the
 * other way isn't what's driving an elevated flag, even if its raw
 * z-score happens to be large. Returns null when nothing is clearly
 * dominant (e.g. two signals contributing about equally), rather than
 * naming a "winner" that isn't a meaningfully bigger factor than the rest.
 */
function drivingSignal(z: SignalBreakdown): DrivingSignal {
  const contributions: Array<[Exclude<DrivingSignal, null>, number]> = [
    ["load", COMPOSITE_WEIGHTS.load * (z.zLoad ?? 0)],
    ["effortCost", COMPOSITE_WEIGHTS.effortCost * (z.zEffortCost ?? 0)],
    ["wellDaily", COMPOSITE_WEIGHTS.wellDaily * (z.zWellDaily ?? 0)],
  ];
  const sorted = [...contributions].sort((a, b) => b[1] - a[1]);
  const [topSignal, topValue] = sorted[0];
  const runnerUpValue = sorted[1][1];
  // Not pushing risk up at all, or too close to the runner-up to call it
  // a real standout (within 20% of the top value) -- name it as "a few
  // things at once" rather than overstating one factor.
  if (topValue <= 0 || topValue - runnerUpValue < topValue * 0.2) return null;
  return topSignal;
}

function drivingSignalClause(first: string, driver: DrivingSignal): string {
  switch (driver) {
    case "load":
      return `${first}'s training load has climbed well past what they're adapted to`;
    case "effortCost":
      return `${first}'s easy runs are costing more effort than a few weeks ago`;
    case "wellDaily":
      return `${first}'s check-ins show a real dip in how they've been feeling`;
    default:
      return `${first}'s numbers are drifting from their normal on more than one front`;
  }
}

// z at or above this means a signal is far outside this athlete's normal on
// its own (for load, an ACWR of about 1.36 or higher).
export const HIGH_SIGNAL_Z = 2;
// Days without a logged run before a score is captioned. Long enough that a
// normal weekend or a couple of rest days never triggers it.
export const NO_RUNS_NOTE_DAYS = 5;

/** The heaviest-contributing signal at or above HIGH_SIGNAL_Z, if any. */
function highSignal(z: SignalBreakdown): Exclude<DrivingSignal, null> | null {
  const high = (
    [
      ["load", z.zLoad ?? 0, COMPOSITE_WEIGHTS.load],
      ["effortCost", z.zEffortCost ?? 0, COMPOSITE_WEIGHTS.effortCost],
      ["wellDaily", z.zWellDaily ?? 0, COMPOSITE_WEIGHTS.wellDaily],
    ] as const
  )
    .filter(([, value]) => value >= HIGH_SIGNAL_Z)
    .sort((a, b) => b[1] * b[2] - a[1] * a[2]);
  return high.length > 0 ? high[0][0] : null;
}

const HIGH_SIGNAL_LABEL: Record<Exclude<DrivingSignal, null>, string> = {
  load: "Training load well above normal",
  effortCost: "Easy runs feel much harder than normal",
  wellDaily: "Check-ins well below normal",
};

export interface ScoreNote {
  kind: "no-runs" | "high-signal";
  label: string;
  detail: string;
}

/**
 * Coach-facing captions for a score that could mislead on its own. These
 * never change the score or status:
 *  - "no-runs": with no runs logged, load decays and the score drifts up. We
 *    can't tell a rest from a forgotten log, so it says what's missing
 *    rather than claiming they didn't run.
 *  - "high-signal": the blend lets a good signal offset a bad one, so a
 *    score short of "Back off" can hide one signal that's very high.
 * Skipped for injured/return-protocol athletes (fewer runs are expected) and
 * before there's enough history for the score to mean anything.
 */
export function scoreNotes(input: {
  status: ReadinessStatus;
  hasEnoughHistory: boolean;
  daysSinceLastRun: number | null; // null = none within the load lookback
  signals: SignalBreakdown;
}): ScoreNote[] {
  const { status, hasEnoughHistory, daysSinceLastRun, signals } = input;
  if (!hasEnoughHistory || status === "INJURED" || status === "RETURN_PROTOCOL") return [];

  const notes: ScoreNote[] = [];
  const high = highSignal(signals);
  if (high && status !== "BACK_OFF") {
    notes.push({
      kind: "high-signal",
      label: HIGH_SIGNAL_LABEL[high],
      detail: "This one signal is high enough to check on, even though the overall score isn't at Back off.",
    });
  }
  if (daysSinceLastRun === null || daysSinceLastRun >= NO_RUNS_NOTE_DAYS) {
    notes.push({
      kind: "no-runs",
      label: daysSinceLastRun === null ? "No runs logged recently" : `No runs logged in ${daysSinceLastRun} days`,
      detail: "Without logged runs the score can look fresher than it really is. They may have run and not logged it.",
    });
  }
  return notes;
}

/**
 * One human sentence per athlete, coach-facing. The headline clause
 * names whichever of load/effort-cost/wellness is actually driving the
 * flag for THIS athlete (see drivingSignal above) instead of a single
 * fixed sentence for every BACK_OFF/EASE_BACK athlete regardless of
 * cause -- two athletes can land in the same status band for very
 * different underlying reasons, and the summary should say which one.
 */
export function plainSignal(fullName: string, status: ReadinessStatus, signals: SignalBreakdown, wellnessAvg: number): string {
  const first = fullName.split(" ")[0];
  const driver = drivingSignal(signals);
  // Skip the secondary wellness clause when wellness IS the headline --
  // otherwise the sentence would mention how they're feeling twice.
  const mood =
    driver === "wellDaily"
      ? ""
      : wellnessAvg < 2.8
        ? ", and their mood and energy have dipped with it"
        : wellnessAvg < 3.5
          ? ", and their sleep has been a little light lately"
          : "";

  switch (status) {
    case "INJURED":
      return `${first} is out with an injury — held out of load tracking until they return.`;
    case "RETURN_PROTOCOL":
      return `${first} is on return-to-run protocol; slower paces are expected right now, so no action needed.`;
    case "BACK_OFF":
      return `${drivingSignalClause(first, driver)}${mood} — worth a real check-in this week.`;
    case "EASE_BACK":
      return `${drivingSignalClause(first, driver)}${mood}; keep an eye on them and maybe soften the next hard day.`;
    default: {
      // Don't call someone "steady" while one signal is far off their normal.
      const high = highSignal(signals);
      if (high) return `${drivingSignalClause(first, high)}, but the rest of their numbers are holding up.`;
      return `${first} is steady — efforts match paces and how they feel is right around their normal.`;
    }
  }
}
