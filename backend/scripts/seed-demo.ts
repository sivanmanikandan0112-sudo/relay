// (Re)builds the demo roster used for screenshots and demo videos: one
// demo coach plus 20 demo athletes across the Girls/Boys squads, each
// with ~12 weeks of check-ins and logged runs, anchored to *today* so the
// Brief, the Board, and every athlete view look current -- stale demo data
// is exactly what makes the Brief look empty (it only shows the current
// ISO week's scores).
//
// What this writes is RAW INPUT ONLY: wellness check-ins, runs, injuries,
// coach notes, roster links. Every readiness score, status, ACWR, and
// weekly trend point is then computed by the app's real scoring pipeline
// (lib/scoring.ts), exactly as if the athletes had really logged it --
// nothing in here hard-codes an output. The scenarios are tuned so the
// roster covers every state the UI can show: back off / ease back / fresh,
// return protocol, an active injury, a brand-new athlete still "building"
// a baseline, spotty check-ins, an athlete who opted in to seeing their
// own score, and one "story" athlete (Maya Chen) whose inputs are tuned
// to land at ACWR 1.42 / readiness 13, the example used in the Maker
// Portfolio write-up.
//
// Safe to re-run any time (do it right before recording -- see below):
//   * It only ever touches accounts whose email ends in @relaydemo.example.
//     Real users are never read, modified, or deleted; it aborts if a
//     demo username is somehow held by a non-demo email.
//   * Existing demo accounts keep their id and password; only their
//     check-ins/runs/scores/injuries/notes/roster links are replaced.
//     Missing ones are created (needs DEMO_PASSWORD in the environment).
//   * Demo-domain accounts that aren't part of this roster are removed.
//
// IMPORTANT for recording: the Workload Analysis numbers (ACWR, acute/
// chronic load) are computed live, relative to the moment someone opens
// the page -- the app has no notion of "as of the day the seed ran". Leave
// a couple of days without new runs and they decay toward 1.0; after ~7pm
// Central the server's (UTC) "today" rolls over and does the same. So:
// re-run this the day you record, before ~7pm Central.
//
// Usage:
//   npm run seed-demo -w backend                      (local database)
//   DEMO_PASSWORD=... DATABASE_URL=... npm run seed-demo -w backend -- --yes-remote
//
// Optional --reset-passwords also sets every demo account's password to
// DEMO_PASSWORD (demo accounts only), so one shared login works across the
// whole roster for a recording. Without it, existing accounts keep theirs.
//
// Anything other than a localhost database requires --yes-remote, so this
// can never run against production by accident.
import bcrypt from "bcryptjs";
import type { Gender, InjuryStatus, SquadName } from "@prisma/client";
import { prisma } from "../src/lib/prisma.js";
import { dayKey, localDayKey } from "../src/lib/date.js";
import { STATUS_LABEL } from "../src/lib/readiness.js";
import { computeReadinessBreakdown, recomputeReadiness } from "../src/lib/scoring.js";

const DEMO_DOMAIN = "relaydemo.example";
const COACH_USERNAME = "coach.demo";
const DAY_MS = 86400000;
const HISTORY_BLOCKS = 12; // 12 x 7 = 84 days of raw history for a veteran athlete
const CHECKPOINT_WEEKS = 8; // weekly ReadinessScore rows kept (this week + 7 prior)

// ---------------------------------------------------------------------
// Scenario model
// ---------------------------------------------------------------------

// One 7-day block of an athlete's training/wellness story. Blocks are
// numbered back from today: block 0 is the most recent 7 days, block 11
// the oldest. Everything is relative to "today", never to a calendar
// weekday, so the same story plays out identically whenever this runs.
interface Block {
  miles: number; // total weekly miles
  runs: number; // runs that week (3-6)
  hardRpe: number; // RPE on the hard (tempo/intervals) day
  easyRpe: number; // RPE on easy days -- kept constant per athlete, like a real runner's "easy = 4"
  easyPaceMult: number; // >1 = easy runs slower than this athlete's baseline
  easyOnly: boolean; // return-to-run: every run is a shakeout
  wellness: number; // typical sleep/mood/energy/motivation rating (1-5)
  soreness: number; // typical soreness rating (1-5, high = worse)
  checkin: number; // probability of checking in on a given day
}

const DEFAULT_BLOCK: Block = {
  miles: 30,
  runs: 5,
  hardRpe: 7,
  easyRpe: 4,
  easyPaceMult: 1,
  easyOnly: false,
  wellness: 4.1,
  soreness: 2,
  checkin: 0.9,
};

type BlockOverride = [number | [number, number], Partial<Block>];

function blocks(base: Partial<Block>, ...overrides: BlockOverride[]): Block[] {
  const out: Block[] = Array.from({ length: HISTORY_BLOCKS }, () => ({ ...DEFAULT_BLOCK, ...base }));
  for (const [where, patch] of overrides) {
    const [from, to] = Array.isArray(where) ? where : [where, where];
    for (let b = from; b <= to; b++) Object.assign(out[b], patch);
  }
  return out;
}

interface Rating {
  sleep: number;
  mood: number;
  energy: number;
  motivation: number;
  soreness: number;
  msg?: string;
}

interface InjurySpec {
  description: string;
  startedDaysAgo: number;
  // Phase changes, as days-ago. Past weekly checkpoints are computed
  // while the injury is in whatever status it had *then*, so an old
  // week reads "Injured" instead of being retroactively rewritten by the
  // injury's current status.
  recoveringSinceDaysAgo?: number;
  resolvedDaysAgo?: number;
}

interface AthleteSpec {
  first: string;
  last: string;
  gender: Extract<Gender, "FEMALE" | "MALE">;
  easyPace: number; // baseline easy-day pace, minutes per mile
  plan: Block[];
  historyDays?: number; // brand-new athletes only have this many days of data
  // Today's check-in. Omitted = derived from block 0's typical ratings;
  // false = hasn't checked in yet today (shows the coach's "Nudge" button).
  today?: Rating | false;
  // Extra slowdown applied to ONLY the most recent easy run, with no
  // random jitter -- lets a scenario dial that one run's effort cost
  // (pace per unit of effort) up or down precisely, since the score reads
  // "latest easy run vs. this athlete's own baseline".
  finalEasyPaceMult?: number;
  msgs?: Record<number, string>; // check-in notes to the coach, keyed by days ago
  noRuns?: Array<[number, number]>; // inclusive days-ago ranges with no runs (injury layoffs)
  injury?: InjurySpec;
  shareReadiness?: boolean;
  notes?: Array<{ daysAgo: number; body: string }>; // from the demo coach to this athlete
}

// ---------------------------------------------------------------------
// The roster
// ---------------------------------------------------------------------

const ROSTER: AthleteSpec[] = [
  // ----- Girls -----
  {
    // The story athlete: a steady ~25 mpw runner thrown into a ~50-mile
    // camp week of hard sessions. Load ratio jumps, her easy runs slow for
    // the same effort, and her check-ins sag -- all three signals at once.
    first: "Maya",
    last: "Chen",
    gender: "FEMALE",
    easyPace: 9.35,
    plan: blocks(
      { miles: 25, runs: 6, hardRpe: 7, easyRpe: 4, wellness: 4.3, soreness: 1.8, checkin: 1 },
      [2, { miles: 27, wellness: 4.1 }],
      [1, { miles: 32, hardRpe: 8, wellness: 3.7, soreness: 2.6 }],
      [0, { miles: 52.5, hardRpe: 9, wellness: 3.1, soreness: 3.7, easyPaceMult: 1.02 }]
    ),
    finalEasyPaceMult: 1.043,
    today: { sleep: 3, mood: 3, energy: 3, motivation: 2, soreness: 4, msg: "Legs felt heavy from the first mile — my easy pace felt like tempo." },
    msgs: {
      2: "Slept about 6 hours again. Camp is a lot, but I want to keep up.",
      4: "Intervals went fine but I was wrecked afterward.",
    },
    notes: [
      {
        daysAgo: 3,
        body: "Noticed your easy pace has been off this week and you mentioned feeling wiped after school — let's dial back Thursday's tempo and see how the weekend feels.",
      },
    ],
  },
  {
    // Peaking and opted in to seeing her own score (Profile -> readiness).
    first: "Zoe",
    last: "Patterson",
    gender: "FEMALE",
    easyPace: 9.55,
    plan: blocks({ miles: 30, runs: 5, wellness: 4.3, soreness: 1.8 }, [0, { miles: 13, wellness: 4.6, soreness: 1.4 }]),
    today: { sleep: 5, mood: 5, energy: 5, motivation: 5, soreness: 1, msg: "Felt smooth and strong today." },
    msgs: { 3: "Loved Tuesday's workout — hit every split." },
    shareReadiness: true,
    notes: [{ daysAgo: 2, body: "Great block, Zoe — you're peaking at the right time. Keep the taper easy and trust the work." }],
  },
  {
    // Mileage creeping up week over week: ease back, not an emergency yet.
    first: "Ava",
    last: "Thompson",
    gender: "FEMALE",
    easyPace: 9.9,
    plan: blocks(
      { miles: 22, runs: 5, wellness: 4.0, soreness: 2.1 },
      [3, { miles: 23 }],
      [2, { miles: 25 }],
      [1, { miles: 26, wellness: 3.9 }],
      [0, { miles: 25, wellness: 4.0, soreness: 2.1 }]
    ),
    finalEasyPaceMult: 1.0,
    today: { sleep: 4, mood: 4, energy: 4, motivation: 5, soreness: 2 },
    msgs: { 1: "Calves are tight today, lots of hills this week." },
  },
  {
    // Steady and solid -- and hasn't checked in yet today, so the coach's
    // "Nudge to check in" button shows, and she's the one to log a live
    // check-in with during a screen recording.
    first: "Lily",
    last: "Foster",
    gender: "FEMALE",
    easyPace: 9.8,
    plan: blocks({ miles: 28, runs: 5, wellness: 4.2, soreness: 1.9 }),
    today: false,
  },
  {
    // Training load is fine; it's the check-ins that fell off a cliff.
    first: "Sophia",
    last: "Nguyen",
    gender: "FEMALE",
    easyPace: 9.7,
    plan: blocks(
      { miles: 27, runs: 5, wellness: 4.2, soreness: 1.9 },
      [1, { wellness: 3.4, soreness: 2.6 }],
      [0, { wellness: 2.5, soreness: 3.3 }]
    ),
    today: { sleep: 2, mood: 2, energy: 2, motivation: 2, soreness: 4, msg: "Barely slept — midterms all week." },
    msgs: { 2: "Not feeling it lately. Running feels like a chore." },
  },
  {
    // Easy runs getting slower for the same effort, load and mood fine.
    first: "Emma",
    last: "Ruiz",
    gender: "FEMALE",
    easyPace: 9.5,
    plan: blocks({ miles: 28, runs: 5, wellness: 4.0, soreness: 2.0 }, [1, { easyPaceMult: 1.015 }], [0, { easyPaceMult: 1.02, wellness: 3.9 }]),
    finalEasyPaceMult: 1.0,
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 3 },
    msgs: { 1: "Easy runs feel slow lately even though I'm not pushing." },
  },
  {
    // Active injury: shows "Injured" -- held out of load tracking.
    first: "Grace",
    last: "Kim",
    gender: "FEMALE",
    easyPace: 9.4,
    plan: blocks({ miles: 30, runs: 5, wellness: 4.1, soreness: 2.0 }, [1, { wellness: 3.6, soreness: 3.0 }], [0, { miles: 0, wellness: 3.3, soreness: 4.0 }]),
    noRuns: [[0, 8]],
    injury: { description: "Right shin — suspected tibial stress reaction", startedDaysAgo: 9 },
    today: { sleep: 3, mood: 3, energy: 3, motivation: 2, soreness: 4, msg: "Shin still hurts walking down stairs. Seeing the doctor Thursday." },
    msgs: { 8: "Sharp pain on the downhill — stopped the run early." },
    notes: [{ daysAgo: 6, body: "Sorry about the shin, Grace. Get it imaged and stay off it — we'll rebuild together when you're cleared." }],
  },
  {
    // Return-to-run protocol: slower paces are expected, so no alarm.
    first: "Olivia",
    last: "Bennett",
    gender: "FEMALE",
    easyPace: 10.0,
    plan: blocks(
      { miles: 28, runs: 5, wellness: 4.0, soreness: 2.0 },
      [[2, 4], { miles: 0, wellness: 3.2, soreness: 3.2 }],
      [1, { miles: 9, runs: 3, easyOnly: true, easyPaceMult: 1.1, wellness: 3.7, soreness: 2.6 }],
      [0, { miles: 14, runs: 4, easyOnly: true, easyPaceMult: 1.12, wellness: 3.9, soreness: 2.3 }]
    ),
    noRuns: [[14, 35]],
    injury: { description: "Left hamstring strain", startedDaysAgo: 36, recoveringSinceDaysAgo: 14 },
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 2 },
    notes: [{ daysAgo: 4, body: "Great first week back, Olivia. Keep it conservative — no strides until we talk Friday." }],
  },
  {
    // Joined 6 days ago: not enough history yet for the score to mean
    // much, so the app labels it "Building" (and the workload panel shows
    // a baseline-progress bar) instead of overselling a number.
    first: "Chloe",
    last: "Martinez",
    gender: "FEMALE",
    easyPace: 10.1,
    historyDays: 6,
    plan: blocks({ miles: 20, runs: 4, wellness: 4.0, soreness: 2.1, checkin: 1 }),
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 2 },
    msgs: { 1: "First week with the team — really excited!" },
  },
  {
    // Fine on paper, but checks in less than half the time: the history
    // grid fills with "No check-in" rows and the coach sees a low count.
    first: "Isabella",
    last: "Cruz",
    gender: "FEMALE",
    easyPace: 9.85,
    plan: blocks({ miles: 26, runs: 5, wellness: 4.0, soreness: 2.0, checkin: 0.45 }),
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 2 },
  },

  // ----- Boys -----
  {
    first: "Ethan",
    last: "Brooks",
    gender: "MALE",
    easyPace: 8.4,
    plan: blocks({ miles: 36, runs: 6, wellness: 4.0, soreness: 2.0 }, [1, { miles: 39, wellness: 3.9 }], [0, { miles: 42, hardRpe: 8, wellness: 3.6, soreness: 2.5 }]),
    finalEasyPaceMult: 1.0,
    today: { sleep: 4, mood: 3, energy: 4, motivation: 3, soreness: 3 },
  },
  {
    first: "Marcus",
    last: "Webb",
    gender: "MALE",
    easyPace: 8.1,
    plan: blocks({ miles: 42, runs: 6, wellness: 4.2, soreness: 1.9 }),
    today: { sleep: 4, mood: 5, energy: 4, motivation: 5, soreness: 2 },
  },
  {
    // The roster's second red flag: a load spike plus run-down check-ins.
    first: "Noah",
    last: "Ramirez",
    gender: "MALE",
    easyPace: 8.6,
    plan: blocks(
      { miles: 28, runs: 5, wellness: 4.1, soreness: 2.0 },
      [2, { miles: 30 }],
      [1, { miles: 36, hardRpe: 8, wellness: 3.6, soreness: 2.7 }],
      [0, { miles: 47, runs: 6, hardRpe: 9, wellness: 3.3, soreness: 3.3, easyPaceMult: 1.015 }]
    ),
    finalEasyPaceMult: 1.01,
    today: { sleep: 3, mood: 3, energy: 4, motivation: 3, soreness: 3, msg: "Everything hurts. Doubles this week are catching up with me." },
  },
  {
    // Tapering into a meet: lighter week, feeling great.
    first: "Caleb",
    last: "Ortiz",
    gender: "MALE",
    easyPace: 7.9,
    plan: blocks({ miles: 44, runs: 6, wellness: 4.3, soreness: 1.8 }, [1, { miles: 36 }], [0, { miles: 26, wellness: 4.6, soreness: 1.4 }]),
    today: { sleep: 5, mood: 5, energy: 5, motivation: 5, soreness: 1, msg: "Feeling fast. Ready for Saturday's meet." },
  },
  {
    first: "Lucas",
    last: "Bennett",
    gender: "MALE",
    easyPace: 8.5,
    plan: blocks({ miles: 36, runs: 5, wellness: 4.1, soreness: 1.9 }),
    today: { sleep: 5, mood: 4, energy: 4, motivation: 5, soreness: 2 },
  },
  {
    // A cleared injury from earlier in the season (shows under "Cleared"):
    // out for three weeks, eased back in, and steady for the last month.
    first: "Mason",
    last: "Diaz",
    gender: "MALE",
    easyPace: 8.3,
    plan: blocks(
      { miles: 34, runs: 5, wellness: 4.1, soreness: 1.9 },
      [[7, 9], { miles: 0, wellness: 3.4, soreness: 3.3 }],
      [6, { miles: 14, runs: 4, easyOnly: true, easyPaceMult: 1.06 }],
      [5, { miles: 22 }],
      [4, { miles: 28 }]
    ),
    noRuns: [[49, 70]],
    injury: { description: "Left ankle sprain", startedDaysAgo: 70, resolvedDaysAgo: 49 },
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 2 },
  },
  {
    // Highest-volume runner on the team, holding it steady.
    first: "Jackson",
    last: "Lee",
    gender: "MALE",
    easyPace: 7.6,
    plan: blocks({ miles: 55, runs: 6, hardRpe: 8, wellness: 4.2, soreness: 2.0 }),
    today: { sleep: 4, mood: 4, energy: 4, motivation: 4, soreness: 2 },
  },
  {
    // Training is steady; sleep and mood have been dragging.
    first: "Aiden",
    last: "Torres",
    gender: "MALE",
    easyPace: 8.7,
    plan: blocks({ miles: 33, runs: 5, wellness: 4.0, soreness: 2.0 }, [1, { wellness: 3.5, soreness: 2.5 }], [0, { wellness: 3.0, soreness: 3.0 }]),
    today: { sleep: 2, mood: 3, energy: 3, motivation: 3, soreness: 4, msg: "Sleep has been bad all week." },
  },
  {
    // Three weeks in: real signal, but "settling in" until 28 days.
    first: "Elijah",
    last: "Park",
    gender: "MALE",
    easyPace: 9.2,
    historyDays: 24,
    plan: blocks({ miles: 20, runs: 4, wellness: 4.0, soreness: 2.1 }),
    today: { sleep: 5, mood: 5, energy: 5, motivation: 4, soreness: 1 },
  },
  {
    first: "Wyatt",
    last: "Reyes",
    gender: "MALE",
    easyPace: 8.0,
    plan: blocks({ miles: 40, runs: 5, wellness: 4.2, soreness: 1.9 }, [0, { miles: 30, wellness: 4.6, soreness: 1.4 }]),
    today: { sleep: 5, mood: 5, energy: 5, motivation: 4, soreness: 1 },
  },
];

const demoUsername = (a: { first: string; last: string }) => `demo.${a.first}.${a.last}`.toLowerCase();
const demoEmail = (username: string) => `${username}@${DEMO_DOMAIN}`;

// ---------------------------------------------------------------------
// Deterministic randomness -- the same athlete always gets the same
// pattern of jitter, so a re-run changes the dates, not the story.
// ---------------------------------------------------------------------

function hashSeed(s: string): number {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// ---------------------------------------------------------------------
// Raw-data generation
// ---------------------------------------------------------------------

type Kind = "easy" | "hard" | "long" | "recovery";

// [day slot within the 7-day block, kind of run, share of that week's miles].
// Slot 0 is the block's most recent day, so today is always an easy run.
const SLOTS: Record<number, Array<[number, Kind, number]>> = {
  6: [[0, "easy", 0.17], [1, "hard", 0.17], [2, "easy", 0.17], [4, "long", 0.26], [5, "easy", 0.17], [6, "recovery", 0.06]],
  5: [[0, "easy", 0.2], [1, "hard", 0.18], [3, "easy", 0.2], [4, "long", 0.28], [5, "easy", 0.14]],
  4: [[0, "easy", 0.22], [1, "hard", 0.22], [4, "long", 0.34], [5, "easy", 0.22]],
  3: [[0, "easy", 0.3], [1, "hard", 0.3], [4, "long", 0.4]],
};

// Team-wide dips in how many people check in on a given day (days ago ->
// multiplier on each athlete's usual check-in rate): a meet trip, a rainy
// off day. Gives the Board's 7-day check-in-rate bars real ups and downs
// instead of a flat wall of ~90%. An athlete whose own rate is 100% (the
// story athlete) checks in every single day -- no weekend or team dips --
// so her history grid and streak stay unbroken.
const TEAM_CHECKIN_DIPS: Record<number, number> = { 1: 0.85, 2: 0.7, 3: 0.55, 4: 0.9, 5: 0.65, 6: 0.8 };

const HARD_DAY_NAMES = ["Tempo run", "Track intervals", "Hill repeats", "Fartlek"];

interface RunRow {
  date: Date;
  runType: string;
  distanceMiles: number;
  durationMin: number;
  rpe: number;
}

interface WellnessRow {
  date: Date;
  day: Date;
  sleep: number;
  mood: number;
  energy: number;
  motivation: number;
  soreness: number;
  msg: string | null;
}

function inRanges(age: number, ranges: Array<[number, number]> | undefined): boolean {
  return !!ranges?.some(([from, to]) => age >= from && age <= to);
}

function buildSeries(spec: AthleteSpec, now: Date, todayMs: number) {
  const rng = mulberry32(hashSeed(`${spec.first} ${spec.last}`));
  const jit = (amp: number) => 1 + (rng() * 2 - 1) * amp;
  const totalDays = spec.historyDays ?? HISTORY_BLOCKS * 7;
  const runs: RunRow[] = [];
  const wellness: WellnessRow[] = [];
  let finalEasyPending = true; // ages ascend, so the first easy run seen is the most recent

  for (let age = 0; age < totalDays; age++) {
    const block = spec.plan[Math.floor(age / 7)];
    const slotInBlock = age % 7;
    const dayMs = todayMs - age * DAY_MS;
    // A past day is stamped at noon UTC (same convention as the app's own
    // backdating, see resolveSubmissionDay); today uses noon too unless
    // that's still in the future, then just before "now".
    const noon = new Date(dayMs + 12 * 3600000);
    const stamp = noon.getTime() > now.getTime() ? new Date(now.getTime() - 60000) : noon;

    // ---- Run ----
    if (block.miles > 0 && !inRanges(age, spec.noRuns)) {
      const slot = SLOTS[clamp(block.runs, 3, 6)].find(([j]) => j === slotInBlock);
      if (slot) {
        const [, rawKind, share] = slot;
        const kind: Kind = block.easyOnly ? "easy" : rawKind;
        const miles = block.miles * share;
        let pace: number;
        let rpe: number;
        let runType: string;
        if (kind === "hard") {
          pace = spec.easyPace * 0.84 * jit(0.03);
          rpe = block.hardRpe;
          runType = HARD_DAY_NAMES[Math.floor(age / 7) % HARD_DAY_NAMES.length];
        } else if (kind === "long") {
          pace = spec.easyPace * 0.97 * jit(0.03);
          rpe = clamp(Math.round((block.easyRpe + block.hardRpe) / 2), 5, 10);
          runType = "Long run";
        } else {
          const base = spec.easyPace * block.easyPaceMult * (kind === "recovery" ? 1.05 : 1);
          const isFinal = finalEasyPending;
          finalEasyPending = false;
          // The latest easy run is exactly spec.finalEasyPaceMult off
          // this athlete's block pace, no jitter (see the field's comment).
          pace = isFinal ? base * (spec.finalEasyPaceMult ?? 1) : base * jit(0.03);
          rpe = block.easyRpe;
          runType = block.easyOnly ? "Shakeout" : kind === "recovery" ? "Recovery jog" : `Easy ${Math.round(miles)}mi`;
        }
        const distanceMiles = Math.max(1, Math.round(miles * jit(0.06) * 100) / 100);
        const durationMin = Math.round(distanceMiles * pace * 60) / 60; // whole seconds, like a real HH:MM:SS entry
        runs.push({ date: stamp, runType, distanceMiles, durationMin, rpe });
      }
    }

    // ---- Check-in ----
    const isToday = age === 0;
    const weekday = new Date(dayMs).getUTCDay();
    const weekendDip = weekday === 0 || weekday === 6 ? 0.8 : 1;
    const forced = spec.msgs?.[age] !== undefined;
    let present: boolean;
    if (isToday) present = spec.today !== false;
    else present = forced || block.checkin >= 1 || rng() < block.checkin * weekendDip * (TEAM_CHECKIN_DIPS[age] ?? 1);
    if (!present) continue;

    const rate = (mean: number) => clamp(Math.round(mean + (rng() * 2 - 1) * 0.9), 1, 5);
    let rating: Rating;
    if (isToday && spec.today) {
      rating = spec.today;
    } else if (isToday) {
      const w = clamp(Math.round(block.wellness), 1, 5);
      rating = { sleep: w, mood: w, energy: w, motivation: w, soreness: clamp(Math.round(block.soreness), 1, 5) };
    } else {
      rating = {
        sleep: rate(block.wellness),
        mood: rate(block.wellness),
        energy: rate(block.wellness),
        motivation: rate(block.wellness),
        soreness: clamp(Math.round(block.soreness + (rng() * 2 - 1) * 0.8), 1, 5),
      };
    }
    wellness.push({
      date: stamp,
      day: new Date(dayMs),
      sleep: rating.sleep,
      mood: rating.mood,
      energy: rating.energy,
      motivation: rating.motivation,
      soreness: rating.soreness,
      msg: (isToday ? rating.msg : spec.msgs?.[age]) ?? null,
    });
  }
  return { runs, wellness };
}

// ---------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------

function assertDemoEmail(email: string, what: string) {
  if (!email.toLowerCase().endsWith(`@${DEMO_DOMAIN}`)) {
    throw new Error(`Refusing to touch ${what}: ${email} is not a @${DEMO_DOMAIN} account.`);
  }
}

// Removes every row that hangs off one demo user, then the user itself.
// Only ever called on demo-domain accounts (see assertDemoEmail callers).
async function purgeDemoUser(userId: string) {
  const athlete = await prisma.athlete.findUnique({ where: { userId } });
  if (athlete) {
    await prisma.note.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.coachAthlete.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.readinessScore.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.wellnessEntry.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.trainingLoad.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.injury.deleteMany({ where: { athleteId: athlete.id } });
    await prisma.athlete.delete({ where: { id: athlete.id } });
  }
  await prisma.loginEvent.deleteMany({ where: { userId } });
  await prisma.pushSubscription.deleteMany({ where: { userId } });
  await prisma.mfaBackupCode.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.note.deleteMany({ where: { coachId: userId } });
  await prisma.coachAthlete.deleteMany({ where: { coachId: userId } });
  await prisma.invite.deleteMany({ where: { invitedById: userId } });
  await prisma.schoolJoinRequest.updateMany({ where: { decidedByUserId: userId }, data: { decidedByUserId: null } });
  await prisma.user.delete({ where: { id: userId } });
}

function injuryAt(spec: InjurySpec, ageDays: number): { status: InjuryStatus; endDate: Date | null } | null {
  if (ageDays > spec.startedDaysAgo) return null; // hadn't happened yet at that checkpoint
  const now = Date.now();
  if (spec.resolvedDaysAgo !== undefined && ageDays <= spec.resolvedDaysAgo) {
    return { status: "RESOLVED", endDate: new Date(now - spec.resolvedDaysAgo * DAY_MS) };
  }
  if (spec.recoveringSinceDaysAgo !== undefined && ageDays <= spec.recoveringSinceDaysAgo) {
    return { status: "RECOVERING", endDate: null };
  }
  return { status: "ACTIVE", endDate: null };
}

async function main() {
  const args = process.argv.slice(2);
  const dbUrl = new URL(process.env.DATABASE_URL ?? "postgresql://missing");
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(dbUrl.hostname);
  console.log(`Target database: ${dbUrl.hostname}${dbUrl.pathname}${isLocal ? " (local)" : " (REMOTE)"}`);
  if (!isLocal && !args.includes("--yes-remote")) {
    console.error("Refusing to run against a non-local database without --yes-remote.");
    process.exit(1);
  }

  const now = new Date();
  const todayMs = localDayKey(now).getTime();
  if (dayKey(now).getTime() !== todayMs) {
    console.log("Note: it's past ~7pm Central, so UTC has already rolled to tomorrow. Live Workload numbers\n      will read one day 'ahead' of this seed; re-run earlier in the day before recording.");
  }

  // ---- Coach + athlete accounts ----
  const girls = await prisma.squad.upsert({ where: { name: "GIRLS" }, update: {}, create: { name: "GIRLS" } });
  const boys = await prisma.squad.upsert({ where: { name: "BOYS" }, update: {}, create: { name: "BOYS" } });
  const squadId: Record<SquadName, string> = { GIRLS: girls.id, BOYS: boys.id };

  let passwordHash: string | null = null;
  async function newPasswordHash(): Promise<string> {
    const pw = process.env.DEMO_PASSWORD;
    if (!pw) throw new Error("A demo account needs creating -- set DEMO_PASSWORD in the environment.");
    passwordHash ??= await bcrypt.hash(pw, 10);
    return passwordHash;
  }

  const existingDemo = await prisma.user.findMany({ where: { email: { endsWith: `@${DEMO_DOMAIN}` } } });
  const wantedUsernames = new Set([COACH_USERNAME, ...ROSTER.map(demoUsername)]);

  // Remove demo accounts that aren't part of this roster (stale/renamed).
  for (const u of existingDemo) {
    if (!wantedUsernames.has(u.username)) {
      assertDemoEmail(u.email, `user ${u.username}`);
      console.log(`Removing stale demo account ${u.username}`);
      await purgeDemoUser(u.id);
    }
  }

  async function ensureUser(username: string, first: string, last: string, role: "COACH" | "ATHLETE") {
    const email = demoEmail(username);
    const found = await prisma.user.findFirst({ where: { OR: [{ username }, { email }] } });
    if (found) {
      assertDemoEmail(found.email, `username ${username}`);
      return prisma.user.update({
        where: { id: found.id },
        data: {
          firstName: first,
          lastName: last,
          role,
          onboardingCompletedAt: found.onboardingCompletedAt ?? now,
          ...(args.includes("--reset-passwords") ? { passwordHash: await newPasswordHash() } : {}),
        },
      });
    }
    return prisma.user.create({
      data: { username, email, passwordHash: await newPasswordHash(), firstName: first, lastName: last, role, onboardingCompletedAt: now },
    });
  }

  const coach = await ensureUser(COACH_USERNAME, "Sam", "Rivera", "COACH");

  const athletes: Array<{ spec: AthleteSpec; athleteId: string; name: string }> = [];
  for (const spec of ROSTER) {
    const username = demoUsername(spec);
    const user = await ensureUser(username, spec.first, spec.last, "ATHLETE");
    const name = `${spec.first} ${spec.last}`;
    const squad: SquadName = spec.gender === "FEMALE" ? "GIRLS" : "BOYS";
    const data = { name, gender: spec.gender, squadId: squadId[squad], shareReadinessWithAthlete: spec.shareReadiness ?? false };
    const athlete = await prisma.athlete.upsert({ where: { userId: user.id }, update: data, create: { ...data, userId: user.id } });
    athletes.push({ spec, athleteId: athlete.id, name });
  }

  // ---- Wipe & regenerate each demo athlete's data ----
  const ids = athletes.map((a) => a.athleteId);
  await prisma.note.deleteMany({ where: { athleteId: { in: ids } } });
  await prisma.coachAthlete.deleteMany({ where: { athleteId: { in: ids } } });
  await prisma.readinessScore.deleteMany({ where: { athleteId: { in: ids } } });
  await prisma.wellnessEntry.deleteMany({ where: { athleteId: { in: ids } } });
  await prisma.trainingLoad.deleteMany({ where: { athleteId: { in: ids } } });
  await prisma.injury.deleteMany({ where: { athleteId: { in: ids } } });

  await prisma.coachAthlete.createMany({ data: ids.map((athleteId) => ({ coachId: coach.id, athleteId })) });

  for (const { spec, athleteId, name } of athletes) {
    const { runs, wellness } = buildSeries(spec, now, todayMs);
    await prisma.trainingLoad.createMany({
      data: runs.map((r) => ({ athleteId, date: r.date, runType: r.runType, distanceMiles: r.distanceMiles, durationMin: r.durationMin, rpe: r.rpe, load: r.rpe * r.durationMin })),
    });
    await prisma.wellnessEntry.createMany({
      data: wellness.map((w) => ({ athleteId, date: w.date, day: w.day, sleep: w.sleep, mood: w.mood, energy: w.energy, motivation: w.motivation, soreness: w.soreness, msg: w.msg })),
    });
    if (spec.notes?.length) {
      await prisma.note.createMany({
        data: spec.notes.map((n) => ({ athleteId, coachId: coach.id, body: n.body, createdAt: new Date(now.getTime() - n.daysAgo * DAY_MS) })),
      });
    }

    const injury = spec.injury
      ? await prisma.injury.create({
          data: { athleteId, description: spec.injury.description, status: "ACTIVE", startDate: new Date(now.getTime() - spec.injury.startedDaysAgo * DAY_MS) },
        })
      : null;

    // Real weekly checkpoints, oldest first, then this week's live score --
    // so the multi-week trend is genuinely computed from the data above.
    // The injury is moved through its phases as time passes, so each past
    // week was scored under the status the injury had *then*.
    for (let weeksAgo = CHECKPOINT_WEEKS - 1; weeksAgo >= 0; weeksAgo--) {
      const checkpointAge = weeksAgo * 7;
      // No score for weeks before this athlete had any data at all -- a
      // brand-new athlete should have one score row, not eight neutral ones.
      if (checkpointAge >= (spec.historyDays ?? HISTORY_BLOCKS * 7)) continue;
      if (injury && spec.injury) {
        const state = injuryAt(spec.injury, checkpointAge);
        if (state) await prisma.injury.update({ where: { id: injury.id }, data: { status: state.status, endDate: state.endDate } });
      }
      await recomputeReadiness(athleteId, new Date(now.getTime() - checkpointAge * DAY_MS));
    }
    console.log(`  seeded ${name.padEnd(18)} ${String(runs.length).padStart(3)} runs  ${String(wellness.length).padStart(3)} check-ins`);
  }

  // ---- Report what the real pipeline produced ----
  console.log("\nCurrent state, as computed by the app's own scoring pipeline:\n");
  console.log("squad  athlete             status           score  ACWR    z_load  z_effort  z_well  history");
  const rows = [];
  for (const { spec, athleteId, name } of athletes) {
    const b = await computeReadinessBreakdown(athleteId, now);
    rows.push({ spec, name, b });
  }
  rows.sort((x, y) => x.b.score - y.b.score);
  const f = (n: number | null) => (n === null ? "  —  " : n.toFixed(2).padStart(5));
  for (const { spec, name, b } of rows) {
    console.log(
      `${(spec.gender === "FEMALE" ? "Girls" : "Boys").padEnd(6)} ${name.padEnd(19)} ${STATUS_LABEL[b.status].padEnd(16)} ${String(b.score).padStart(4)}   ${b.acwr.toFixed(3)}  ${f(b.zLoad)}   ${f(b.zEffortCost)}   ${f(b.zWellDaily)}   ${Math.floor(b.daysOfHistory)}d`
    );
  }
  console.log(`\nDemo coach: ${COACH_USERNAME} -- ${ROSTER.length} athletes on the roster. Logins use the existing demo passwords (new accounts: DEMO_PASSWORD).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
