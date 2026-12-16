import { type Static, t } from "elysia";
import { DateTime, DateTimeOrNull } from "../common/response-schemas";

import { CLASS_RECURRENCES } from "./dto/coach.dto";
import { DIMENSIONS } from "./rubric";

export const MODEL_INITIATIVES_MAX = 3;
export const MONTHLY_INITIATIVES_MAX =
  MODEL_INITIATIVES_MAX + DIMENSIONS.length;

// ─── Coach response schemas ────────────────────────────────────────────────
//
// Pure TypeBox schemas for the /coach/* responses, kept in a side-effect-free
// module (no Redis/db imports) so they can be unit-tested directly. Elysia
// strips any response property NOT declared here, so these schemas are the
// contract that decides what actually reaches the portal.

export const ClusterSchema = t.Object({
  name: t.String(),
  weight: t.Number(),
  scorePct: t.Union([t.Number(), t.Null()]),
  contribution: t.Number(),
});

export const DimensionSchema = t.Object({
  n: t.Number(),
  name: t.String(),
  score: t.Union([t.Number(), t.Null()]),
  note: t.Optional(t.String()),
});

// One fully-written coaching point (heading + prose paragraphs) emitted by the
// pipeline for the desktop view. Must be declared so Elysia doesn't strip the
// prose from the response before it reaches the portal.
export const FeedbackPointSchema = t.Object({
  title: t.String(),
  paragraphs: t.Array(t.String()),
  evidence: t.Optional(t.Object({ quote: t.String(), timestamp: t.String() })),
});

// A timestamped moment inside a report section (e.g. a Key Moment or a Session
// Flow Timeline entry). `timestamp` is a display string ("[50:03]"), optional.
export const MomentSchema = t.Object({
  timestamp: t.Optional(t.String()),
  detail: t.String(),
});

// A generic, ordered report section (Key Moments, Session Flow Timeline,
// Vulnerability Moments, Question Classification, Score Composition, …). Any
// mix of paragraphs, bullets, and timestamped moments. Declared so Elysia
// passes `report.sections` through instead of stripping it.
export const SectionSchema = t.Object({
  title: t.String(),
  paragraphs: t.Optional(t.Array(t.String())),
  bullets: t.Optional(t.Array(t.String())),
  moments: t.Optional(t.Array(MomentSchema)),
});

// One registered class. `classDate` is an ISO yyyy-mm-dd string or null (no
// pinned date). `zoomLink` is the URL the Notetaker bot joins, at `startTime`
// (24-hour HH:MM) in `timeZone` (IANA); `notetaker` false keeps the bot out.
const CLASS_FIELDS = {
  id: t.String(),
  name: t.String(),
  classDate: t.Union([t.String(), t.Null()]),
  recurrence: t.UnionEnum(CLASS_RECURRENCES),
  zoomLink: t.String(),
  startTime: t.Union([t.String(), t.Null()]),
  timeZone: t.Union([t.String(), t.Null()]),
  notetaker: t.Boolean(),
  // The class's recordings page, opened without signing in, or null when it
  // is turned off (ThorSPB/notetaker D33).
  shareUrl: t.Union([t.String(), t.Null()]),
};

export const CoachClassSchema = t.Object(CLASS_FIELDS);

// One class in the admin export, the class fields plus the leader it belongs
// to (name / email / roster id) so an admin (and the notetaker) can map each
// meeting link to a coach without a second lookup.
export const AdminCoachClassSchema = t.Object({
  ...CLASS_FIELDS,
  leader: t.Object({
    id: t.Union([t.String(), t.Null()]),
    name: t.String(),
    email: t.String(),
  }),
});

// Whether the signed-in leader connected their Zoom account to the notetaker.
// `known` false: the notetaker did not answer, so `connected` means nothing.
export const NotetakerStatusSchema = t.Object({
  known: t.Boolean(),
  connected: t.Boolean(),
  zoomEmail: t.Union([t.String(), t.Null()]),
  connectUrl: t.String(),
  // The same, started in the portal: Zoom brings the coach back to it.
  portalConnectUrl: t.String(),
  // The connection lets Class Setup create, change and delete its meetings;
  // false while connected → connect again to grant that (notetaker D31).
  canManageMeetings: t.Boolean(),
});

const LeaderRefSchema = t.Union([
  t.Object({ id: t.String(), name: t.String() }),
  t.Null(),
]);

// A connected coach's scheduled Zoom meeting, in Class Setup's terms.
const MEETING_FIELDS = {
  meetingId: t.String(),
  topic: t.String(),
  joinUrl: t.String(),
  hostEmail: t.String(),
  classDate: t.Union([t.String(), t.Null()]),
  startTime: t.Union([t.String(), t.Null()]),
  timeZone: t.Union([t.String(), t.Null()]),
  recurrence: t.String(),
  invited: t.Boolean(),
  classId: t.Union([t.String(), t.Null()]),
};

// The admin's view of the notetaker: connected Zoom accounts and their
// scheduled meetings, in Class Setup's terms. `classId` names the class that
// already records a meeting. `available` false: the notetaker did not answer.
export const NotetakerZoomSchema = t.Object({
  available: t.Boolean(),
  connectUrl: t.String(),
  connections: t.Array(
    t.Object({
      email: t.String(),
      name: t.String(),
      connectedAt: t.Union([t.String(), t.Null()]),
      leader: LeaderRefSchema,
    }),
  ),
  meetings: t.Array(
    t.Object({
      ...MEETING_FIELDS,
      leader: LeaderRefSchema,
    }),
  ),
});

// The signed-in leader's own scheduled Zoom meetings (their connected
// account), to pick the ones the bot records. `classId` names their class
// that already records a meeting.
export const NotetakerMeetingsSchema = t.Object({
  available: t.Boolean(),
  meetings: t.Array(t.Object(MEETING_FIELDS)),
});

// What the bot did, per class id: its next start on the bot's calendar and
// its latest runs. `status`: starting, joining, waiting_room, in_meeting,
// recording, recording_denied, processing, recorded, failed. `reason` (a
// failure): not_admitted, recording_denied, meeting_not_started, bot_error.
// `available` false: the notetaker did not answer.
export const NotetakerActivitySchema = t.Object({
  available: t.Boolean(),
  classes: t.Record(
    t.String(),
    t.Object({
      next: t.Union([t.String(), t.Null()]),
      recent: t.Array(
        t.Object({
          start: t.Union([t.String(), t.Null()]),
          status: t.String(),
          reason: t.Union([t.String(), t.Null()]),
          updatedAt: t.Union([t.String(), t.Null()]),
        }),
      ),
    }),
  ),
});

// A leader disconnected their Zoom account from the notetaker. `disconnected`
// false: nothing was connected on their addresses.
export const NotetakerDisconnectSchema = t.Object({
  available: t.Boolean(),
  disconnected: t.Boolean(),
});

// A coaching note as returned to the portal. Declared so Elysia passes
// `report.notes` through instead of stripping it.
export const NoteSchema = t.Object({
  id: t.String(),
  body: t.String(),
  createdAt: t.String(),
  emailed: t.Boolean(),
});

export const ReportSchema = t.Object({
  id: t.String(),
  date: t.String(),
  dateLabel: t.String(),
  session: t.String(),
  topic: t.String(),
  duration: t.String(),
  attendees: t.Union([t.Number(), t.Null()]),
  newcomers: t.Number(),
  score: t.Number(),
  base: t.Number(),
  newcomerBonus: t.Number(),
  sizeBonus: t.Number(),
  status: t.String(),
  statusEmoji: t.String(),
  clusters: t.Array(ClusterSchema),
  dimensions: t.Array(DimensionSchema),
  bigIdeas: t.Array(t.String()),
  feedback: t.Object({
    headline: t.String(),
    strengths: t.Array(t.String()),
    improvements: t.Array(t.String()),
    recommendations: t.Array(t.String()),
    // NEW, long-form prose (desktop). Optional so pre-prose reports validate.
    overview: t.Optional(t.Array(t.String())),
    strengthsProse: t.Optional(t.Array(FeedbackPointSchema)),
    improvementsProse: t.Optional(t.Array(FeedbackPointSchema)),
    recommendationsProse: t.Optional(t.Array(FeedbackPointSchema)),
  }),
  // Ordered PDF-parity sections rendered after Recommendations. Optional so
  // reports generated before this feature still validate.
  sections: t.Optional(t.Array(SectionSchema)),
  docUrl: t.Optional(t.String()),
  pdfUrl: t.Optional(t.String()),
  // Admin-editable recording URL + coaching notes, overlaid from the DB.
  // Optional so bundled reports without them still validate.
  recordingUrl: t.Optional(t.String()),
  attachedRecordingUrl: t.Optional(t.Union([t.String(), t.Null()])),
  // DETAIL-ONLY (task 4.5). Says whether VerseMate holds a recording, never
  // where it is, the address is minted per session by
  // GET /coach/reports/:reportId/recording-url. Kept off `recordingUrl`
  // because that field is overlaid onto every row of every list, so carrying
  // an address here would sign one URL per session on each page load.
  hasRetainedRecording: t.Optional(t.Boolean()),
  notes: t.Optional(t.Array(NoteSchema)),
});

const keeps = { additionalProperties: true } as const;

export const ReportSummaryItemSchema = t.Object(
  {
    id: t.String(),
    date: t.String(),
    dateLabel: t.Optional(t.String()),
    session: t.Optional(t.String()),
    topic: t.Optional(t.String()),
    duration: t.Optional(t.String()),
    attendees: t.Optional(t.Union([t.Number(), t.Null()])),
    newcomers: t.Optional(t.Number()),
    score: t.Optional(t.Number()),
    status: t.Optional(t.String()),
    statusEmoji: t.Optional(t.String()),
    pdfUrl: t.Optional(t.String()),
    docUrl: t.Optional(t.String()),
    held: t.Optional(t.Boolean()),
    hasRetainedRecording: t.Optional(t.Boolean()),
    attachedRecordingUrl: t.Optional(t.Union([t.String(), t.Null()])),
  },
  keeps,
);

export type ReportSummaryItem = Static<typeof ReportSummaryItemSchema>;

// ─── Monthly cross-leader analysis ─────────────────────────────────────────

export const MonthlyLeaderSchema = t.Object({
  id: t.String(),
  name: t.String(),
  group: t.String(),
  sessions: t.Number(),
  avgScore: t.Union([t.Number(), t.Null()]),
  status: t.String(),
  statusEmoji: t.String(),
  dimensions: t.Array(
    t.Object({
      n: t.Number(),
      name: t.String(),
      avg: t.Union([t.Number(), t.Null()]),
    }),
  ),
  delta: t.Union([t.Number(), t.Null()]),
});

const ProgramReportSchema = t.Object({
  month: t.String(),
  monthLabel: t.String(),
  overview: t.Object({
    sessions: t.Number(),
    leaders: t.Number(),
    from: t.String(),
    to: t.String(),
  }),
  leaderboard: t.Array(
    t.Object({
      id: t.String(),
      name: t.String(),
      composite: t.Number(),
      status: t.String(),
    }),
  ),
  bands: t.Array(t.Object({ label: t.String(), count: t.Number() })),
  heatMap: t.Object({
    dimensions: t.Array(t.Object({ n: t.Number(), name: t.String() })),
    rows: t.Array(
      t.Object({
        id: t.String(),
        name: t.String(),
        cells: t.Array(
          t.Object({
            n: t.Number(),
            avg: t.Union([t.Number(), t.Null()]),
            mark: t.Union([
              t.Literal("strong"),
              t.Literal("middle"),
              t.Literal("weak"),
              t.Null(),
            ]),
          }),
        ),
      }),
    ),
  }),
  trends: t.Object({
    priorAvg: t.Union([t.Number(), t.Null()]),
    allTimeAvg: t.Union([t.Number(), t.Null()]),
    bestImproving: t.Union([
      t.Object({ id: t.String(), name: t.String(), delta: t.Number() }),
      t.Null(),
    ]),
    mostImprovedDimension: t.Union([
      t.Object({ name: t.String(), delta: t.Number() }),
      t.Null(),
    ]),
    needsAttention: t.Union([
      t.Object({ name: t.String(), avg: t.Number() }),
      t.Null(),
    ]),
    text: t.Array(t.String()),
  }),
  snapshots: t.Array(
    t.Object({ id: t.String(), name: t.String(), text: t.String() }),
  ),
  priorityMatrix: t.Object({
    lowest: t.Array(t.String()),
    declining: t.Array(t.String()),
    plateau: t.Array(t.String()),
  }),
  initiatives: t.Array(t.String()),
  executiveSummary: t.Array(t.String()),
});

export const MonthlySchema = t.Object({
  month: t.String(),
  monthLabel: t.String(),
  program: t.Object({
    sessions: t.Number(),
    activeLeaders: t.Number(),
    newcomers: t.Number(),
    avgScore: t.Union([t.Number(), t.Null()]),
    clusters: t.Array(
      t.Object({
        name: t.String(),
        weight: t.Number(),
        avg: t.Union([t.Number(), t.Null()]),
      }),
    ),
    delta: t.Union([t.Number(), t.Null()]),
  }),
  leaders: t.Array(MonthlyLeaderSchema),
  // Months (YYYY-MM) that actually have reports, newest first, drives the
  // portal's month picker so only completed months are selectable.
  availableMonths: t.Array(t.String()),
  // Program-wide narrative prose for the month (Executive Summary + Trends),
  // or null. Passed through from the coaching pipeline's shared generator.
  narrative: t.Union([
    t.Object({
      executiveSummary: t.Array(t.String()),
      trends: t.Array(t.String()),
    }),
    t.Null(),
  ]),
  programReport: t.Optional(ProgramReportSchema),
});

// ─── Per-leader monthly summary (full parity with the individual monthly PDF)

const NumOrNull = t.Union([t.Number(), t.Null()]);
const DimStat = t.Union([
  t.Object({ name: t.String(), val: t.Number() }),
  t.Null(),
]);

export const LeaderMonthlySummarySchema = t.Object({
  month: t.String(),
  monthLabel: t.String(),
  priorMonthLabel: t.String(),
  leaderId: t.String(),
  leaderName: t.String(),
  group: t.String(),
  sessionsCount: t.Number(),
  composite: t.Number(),
  status: t.Object({ label: t.String(), emoji: t.String() }),
  priorComposite: NumOrNull,
  delta: NumOrNull,
  clusterAvg: t.Object({
    tc: NumOrNull,
    bm: NumOrNull,
    ep: NumOrNull,
    br: NumOrNull,
  }),
  glance: t.Object({
    rows: t.Array(
      t.Object({
        date: t.String(),
        session: t.String(),
        bm: NumOrNull,
        tc: NumOrNull,
        ep: NumOrNull,
        br: NumOrNull,
        composite: t.Number(),
        status: t.String(),
      }),
    ),
    avg: t.Object({
      bm: NumOrNull,
      tc: NumOrNull,
      ep: NumOrNull,
      br: NumOrNull,
      composite: t.Number(),
      status: t.String(),
    }),
  }),
  trajectory: t.Array(
    t.Object({
      date: t.String(),
      session: t.String(),
      composite: t.Number(),
      status: t.String(),
      delta: NumOrNull,
    }),
  ),
  clusters: t.Array(
    t.Object({
      key: t.String(),
      name: t.String(),
      weight: t.Number(),
      avgPct: NumOrNull,
      statusLabel: t.String(),
      strongestDim: DimStat,
      weakestDim: DimStat,
      insight: t.String(),
    }),
  ),
  profile: t.Optional(
    t.Object({
      study: t.Optional(t.String()),
      format: t.Optional(t.String()),
      groupSize: t.Optional(t.Union([t.String(), t.Number()])),
    }),
  ),
  strengths: t.Array(t.Object({ text: t.String(), session: t.String() })),
  growth: t.Array(t.Object({ text: t.String(), session: t.String() })),
  trends: t.Array(t.String()),
  conversationGuide: t.Array(t.Object({ label: t.String(), q: t.String() })),
  focus: t.Object({
    clusterName: t.String(),
    clusterPct: NumOrNull,
    goals: t.Array(t.String()),
  }),
  sessions: t.Array(
    t.Object({
      date: t.String(),
      session: t.String(),
      composite: t.Number(),
      status: t.String(),
      dimensions: t.Array(
        t.Object({
          n: t.Number(),
          name: t.String(),
          cluster: t.String(),
          score: NumOrNull,
          note: t.String(),
        }),
      ),
    }),
  ),
});

export const LeaderMonthlyResponseSchema = t.Object({
  profile: t.Object({ id: t.String(), name: t.String(), group: t.String() }),
  summary: t.Union([LeaderMonthlySummarySchema, t.Null()]),
  availableMonths: t.Array(t.String()),
});

/**
 * The rubric contract served by GET /coach/rubric. Every field exists because a
 * portal surface needs it: cluster names and weights for the breakdown,
 * dimension -> cluster with each explainer and research-backed target for the
 * expandable dimension detail, and BOTH band scales, composite status and the
 * 1-5 dimension labels, so no client keeps its own list.
 */
export const RubricContractSchema = t.Object({
  model: t.String(),
  clusters: t.Array(t.Object({ name: t.String(), weight: t.Number() })),
  dimensions: t.Array(
    t.Object({
      n: t.Number(),
      name: t.String(),
      cluster: t.String(),
      clusterWeight: t.Number(),
      what: t.String(),
      target: t.String(),
    }),
  ),
  statusBands: t.Array(
    t.Object({ min: t.Number(), label: t.String(), emoji: t.String() }),
  ),
  dimensionBands: t.Array(t.Object({ min: t.Number(), label: t.String() })),
});

/** What an admin sees reviewing a report's dimension scores (task 5.7). */
export const ReviewStateSchema = t.Object({
  reportId: t.String(),
  delivered: t.Boolean(),
  base: t.Number(),
  humanCorrected: t.Boolean(),
  firstLesson: t.Boolean(),
  firstLessonSource: t.Union([t.String(), t.Null()]),
  firstLessonLine: t.Union([t.String(), t.Null()]),
  parallelRun: t.Boolean(),
  dimensions: t.Array(
    t.Object({
      n: t.Number(),
      score: t.Union([t.Number(), t.Null()]),
      rationale: t.String(),
      provenance: t.String(),
      modelVersion: t.Union([t.String(), t.Null()]),
      languageModel: t.Union([t.String(), t.Null()]),
      promptVersion: t.Union([t.String(), t.Null()]),
      settings: t.Union([
        t.Object({
          temperature: t.Union([t.Number(), t.Null()]),
          reasoningEffort: t.Union([t.String(), t.Null()]),
        }),
        t.Null(),
      ]),
    }),
  ),
});

const SendsSchema = t.Array(
  t.Object({
    email: t.String(),
    delivered: t.Boolean(),
    error: t.Optional(t.String()),
    neverConfirmed: t.Optional(t.Literal(true)),
  }),
);

export const RevisionResultSchema = t.Object({
  applied: t.Boolean(),
  refusal: t.Optional(t.String()),
  violations: t.Optional(t.Array(t.String())),
  coldRecall: t.Optional(t.Array(t.String())),
  revision: t.Optional(t.Number()),
  firstLesson: t.Optional(t.Boolean()),
  base: t.Optional(t.Number()),
  score: t.Optional(t.Number()),
  status: t.Optional(t.String()),
  sent: t.Optional(t.Boolean()),
  pending: t.Optional(t.String()),
  sends: t.Optional(SendsSchema),
  skipped: t.Optional(t.Array(t.String())),
});

const AmendedProseSchema = t.Array(
  t.Object({
    title: t.String({ maxLength: 500 }),
    paragraphs: t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
    evidence: t.Optional(
      t.Object({
        quote: t.String({ maxLength: 4000 }),
        timestamp: t.String({ maxLength: 50 }),
      }),
    ),
  }),
  { maxItems: 10 },
);

export const ImprovementsEditBodySchema = t.Object({
  improvements: t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
  improvementsProse: t.Optional(AmendedProseSchema),
});

export const BigIdeasReviewRowSchema = t.Object({
  value: t.String({ maxLength: 200 }),
  rating: t.Union([
    t.Literal("STRONG"),
    t.Literal("ON TARGET"),
    t.Literal("NEEDS WORK"),
    t.Literal("N/A"),
  ]),
});

export const AmendmentBodySchema = t.Object({
  dimensions: t.Optional(
    t.Array(
      t.Object({
        n: t.Integer({ minimum: 1, maximum: 12 }),
        score: t.Union([t.Integer({ minimum: 1, maximum: 5 }), t.Null()]),
        rationale: t.String({ maxLength: 4000 }),
      }),
      { maxItems: 12 },
    ),
  ),
  firstLesson: t.Optional(t.Boolean()),
  bigIdeasReview: t.Optional(BigIdeasReviewRowSchema),
  body: t.Optional(
    t.Object({
      headline: t.Optional(t.String({ maxLength: 500 })),
      overview: t.Optional(
        t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
      ),
      strengths: t.Optional(
        t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
      ),
      improvements: t.Optional(
        t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
      ),
      recommendations: t.Optional(
        t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 }),
      ),
      strengthsProse: t.Optional(AmendedProseSchema),
      improvementsProse: t.Optional(AmendedProseSchema),
      recommendationsProse: t.Optional(AmendedProseSchema),
    }),
  ),
});

export const RevisionSendSchema = t.Object({
  sent: t.Boolean(),
  refusal: t.Optional(t.String()),
  revision: t.Optional(t.Number()),
  sends: t.Optional(SendsSchema),
  skipped: t.Optional(t.Array(t.String())),
});

const StoredProseSchema = t.Array(
  t.Object(
    {
      title: t.String(),
      paragraphs: t.Array(t.String()),
      evidence: t.Optional(
        t.Object({ quote: t.String(), timestamp: t.String() }),
      ),
    },
    keeps,
  ),
);

const AmendedFieldValue = t.Union([
  t.String(),
  t.Array(t.String()),
  StoredProseSchema,
  t.Null(),
]);

const FieldChangeSchema = t.Object({
  from: t.Optional(AmendedFieldValue),
  to: AmendedFieldValue,
});

const ScoreAndRationaleSchema = t.Object({
  score: t.Union([t.Number(), t.Null()]),
  rationale: t.String(),
});

const RevisionPreviousSchema = t.Partial(
  t.Object(
    {
      summary: t.Object(
        {
          dateLabel: t.Optional(t.String()),
          session: t.Optional(t.String()),
          topic: t.Optional(t.String()),
          duration: t.Optional(t.String()),
          attendees: t.Optional(t.Union([t.Number(), t.Null()])),
          newcomers: t.Optional(t.Number()),
          score: t.Optional(t.Number()),
          status: t.Optional(t.String()),
          statusEmoji: t.Optional(t.String()),
          pdfUrl: t.Optional(t.String()),
          docUrl: t.Optional(t.String()),
        },
        keeps,
      ),
      metrics: t.Object(
        {
          base: t.Optional(t.Number()),
          newcomerBonus: t.Optional(t.Number()),
          sizeBonus: t.Optional(t.Number()),
          clusters: t.Optional(
            t.Array(t.Object(ClusterSchema.properties, keeps)),
          ),
          dimensions: t.Optional(
            t.Array(t.Object(DimensionSchema.properties, keeps)),
          ),
        },
        keeps,
      ),
      body: t.Object(
        {
          bigIdeas: t.Optional(t.Array(t.String())),
          feedback: t.Optional(
            t.Object(
              {
                headline: t.Optional(t.String()),
                overview: t.Optional(t.Array(t.String())),
                strengths: t.Optional(t.Array(t.String())),
                improvements: t.Optional(t.Array(t.String())),
                recommendations: t.Optional(t.Array(t.String())),
                strengthsProse: t.Optional(StoredProseSchema),
                improvementsProse: t.Optional(StoredProseSchema),
                recommendationsProse: t.Optional(StoredProseSchema),
              },
              keeps,
            ),
          ),
          sections: t.Optional(
            t.Array(t.Object(SectionSchema.properties, keeps)),
          ),
        },
        keeps,
      ),
      firstLesson: t.Boolean(),
      dimensions: t.Array(
        t.Object({
          n: t.Number(),
          score: t.Union([t.Number(), t.Null()]),
          rationale: t.String(),
          provenance: t.String(),
        }),
      ),
    },
    keeps,
  ),
);

const RevisionChangesSchema = t.Object(
  {
    dimensions: t.Optional(
      t.Array(
        t.Object({
          n: t.Number(),
          from: ScoreAndRationaleSchema,
          to: ScoreAndRationaleSchema,
        }),
      ),
    ),
    firstLesson: t.Optional(t.Object({ from: t.Boolean(), to: t.Boolean() })),
    body: t.Optional(
      t.Object({
        headline: t.Optional(FieldChangeSchema),
        overview: t.Optional(FieldChangeSchema),
        strengths: t.Optional(FieldChangeSchema),
        improvements: t.Optional(FieldChangeSchema),
        recommendations: t.Optional(FieldChangeSchema),
        strengthsProse: t.Optional(FieldChangeSchema),
        improvementsProse: t.Optional(FieldChangeSchema),
        recommendationsProse: t.Optional(FieldChangeSchema),
      }),
    ),
  },
  keeps,
);

const EditChangesSchema = t.Object(
  {
    improvements: t.Optional(FieldChangeSchema),
    improvementsProse: t.Optional(FieldChangeSchema),
  },
  keeps,
);

export type RevisionPrevious = Static<typeof RevisionPreviousSchema>;
export type RevisionChanges = Static<typeof RevisionChangesSchema>;
export type EditChanges = Static<typeof EditChangesSchema>;

export const RevisionsSchema = t.Object({
  revisions: t.Array(
    t.Union([
      t.Object({
        kind: t.Literal("revision"),
        revision: t.Number(),
        previous: RevisionPreviousSchema,
        changes: RevisionChangesSchema,
        amendedBy: t.Union([t.String(), t.Null()]),
        amendedAt: DateTime,
        sentTo: t.Array(t.String()),
        skipped: t.Array(t.String()),
        sentAt: DateTimeOrNull,
        attemptedTo: t.Array(t.String()),
      }),
      t.Object({
        kind: t.Literal("edit"),
        edit: t.Number(),
        changes: EditChangesSchema,
        editedBy: t.Union([t.String(), t.Null()]),
        editedAt: DateTime,
      }),
    ]),
  ),
});

/** Recording-bot coverage across the roster (task 4.7; the 9.1 gate). */
export const CoverageReportSchema = t.Object({
  windowDays: t.Number(),
  allCovered: t.Boolean(),
  leaders: t.Array(
    t.Object({
      coachId: t.String(),
      name: t.String(),
      email: t.String(),
      covered: t.Boolean(),
      basis: t.Union([
        t.Literal("observed"),
        t.Literal("rotating-class"),
        t.Literal("attested-not-teaching"),
        t.Literal("attestation-lapsed"),
        t.Literal("no-observation"),
      ]),
      observedSessions: t.Number(),
      accountStatus: t.String(),
      linkedClassName: t.Union([t.String(), t.Null()]),
      classAlert: t.Boolean(),
      attestedAt: t.Union([t.String(), t.Null()]),
      attestedBy: t.Union([t.String(), t.Null()]),
    }),
  ),
});

const ComparedDimensionSchema = t.Object({
  n: t.Number(),
  host: t.Union([t.Number(), t.Null()]),
  backend: t.Union([t.Number(), t.Null()]),
  difference: t.Union([t.Number(), t.Null()]),
});

const SessionRefSchema = t.Object({
  sourceSessionId: t.String(),
  reportId: t.String(),
});

export const ParallelRunComparisonSchema = t.Object({
  sessions: t.Array(
    t.Object({
      coachId: t.String(),
      date: t.String(),
      backend: t.Object({
        sourceSessionId: t.String(),
        reportId: t.String(),
        composite: t.Number(),
      }),
      host: t.Object({
        reportId: t.String(),
        composite: t.Union([t.Number(), t.Null()]),
      }),
      compositeDifference: t.Union([t.Number(), t.Null()]),
      dimensions: t.Array(ComparedDimensionSchema),
      withinOne: t.Number(),
      comparable: t.Number(),
      flagged: t.Boolean(),
      flagReasons: t.Array(
        t.Union([
          t.Literal("composite"),
          t.Literal("dimension"),
          t.Literal("one-sided-not-applicable"),
        ]),
      ),
    }),
  ),
  needsPairing: t.Array(
    t.Object({
      coachId: t.String(),
      date: t.String(),
      backend: t.Array(SessionRefSchema),
      host: t.Array(t.Object({ reportId: t.String() })),
    }),
  ),
  unmatched: t.Object({
    backend: t.Array(
      t.Object({
        coachId: t.String(),
        date: t.String(),
        sourceSessionId: t.String(),
        reportId: t.String(),
      }),
    ),
    host: t.Array(
      t.Object({ coachId: t.String(), date: t.String(), reportId: t.String() }),
    ),
  }),
  share: t.Object({
    withinOne: t.Number(),
    comparable: t.Number(),
    ratio: t.Union([t.Number(), t.Null()]),
  }),
  counts: t.Object({
    compared: t.Number(),
    flagged: t.Number(),
    needsPairing: t.Number(),
    unmatchedBackend: t.Number(),
    unmatchedHost: t.Number(),
  }),
});

const NotetakerSideSchema = t.Object({
  sourceSessionId: t.String(),
  state: t.String(),
  reportId: t.Union([t.String(), t.Null()]),
  composite: t.Union([t.Number(), t.Null()]),
});

const NotetakerPlaceSchema = {
  coachId: t.Union([t.String(), t.Null()]),
  rotatingClassId: t.Union([t.Number(), t.Null()]),
  date: t.String(),
};

/** The notetaker shadow beside the Fireflies bot (COACH_NOTETAKER_SHADOW). */
export const NotetakerComparisonSchema = t.Object({
  enabled: t.Boolean(),
  since: t.Union([t.String(), t.Null()]),
  pairs: t.Array(
    t.Object({
      ...NotetakerPlaceSchema,
      classKey: t.Union([t.String(), t.Null()]),
      fireflies: NotetakerSideSchema,
      notetaker: NotetakerSideSchema,
      comparison: t.Union([
        t.Object({
          compositeDifference: t.Union([t.Number(), t.Null()]),
          dimensions: t.Array(
            t.Object({
              n: t.Number(),
              fireflies: t.Union([t.Number(), t.Null()]),
              notetaker: t.Union([t.Number(), t.Null()]),
              difference: t.Union([t.Number(), t.Null()]),
            }),
          ),
          withinOne: t.Number(),
          comparable: t.Number(),
          flagged: t.Boolean(),
          flagReasons: t.Array(
            t.Union([
              t.Literal("composite"),
              t.Literal("dimension"),
              t.Literal("one-sided-not-applicable"),
            ]),
          ),
        }),
        t.Null(),
      ]),
    }),
  ),
  needsPairing: t.Array(
    t.Object({
      ...NotetakerPlaceSchema,
      fireflies: t.Array(NotetakerSideSchema),
      notetaker: t.Array(NotetakerSideSchema),
    }),
  ),
  unmatched: t.Object({
    fireflies: t.Array(
      t.Object({ ...NotetakerPlaceSchema, ...NotetakerSideSchema.properties }),
    ),
    notetaker: t.Array(
      t.Object({ ...NotetakerPlaceSchema, ...NotetakerSideSchema.properties }),
    ),
  }),
  share: t.Object({
    withinOne: t.Number(),
    comparable: t.Number(),
    ratio: t.Union([t.Number(), t.Null()]),
  }),
  counts: t.Object({
    pairs: t.Number(),
    compared: t.Number(),
    flagged: t.Number(),
    needsPairing: t.Number(),
    unmatchedFireflies: t.Number(),
    unmatchedNotetaker: t.Number(),
  }),
});

export const AddressChangeDescriptionSchema = t.Union([
  t.Object({
    leaderName: t.String(),
    newEmail: t.String(),
    state: t.Literal("pending"),
    expiresAt: t.String(),
  }),
  t.Object({
    state: t.Union([
      t.Literal("expired"),
      t.Literal("confirmed"),
      t.Literal("superseded"),
      t.Literal("refused"),
    ]),
    expiresAt: t.String(),
  }),
]);

export const EMAIL_RULE =
  "Enter one email address: letters, digits and . _ % + - before the @, then a domain such as example.org, with no trailing dot";

const PARALLEL_RUN_SESSION =
  "This session was observed during the parallel run: it is kept for admin comparison and never sent";

const PARALLEL_RUN =
  "The pipeline is in its parallel run: nothing is sent until cutover";

const NO_MAILER = "No mailer is configured";

export interface CoachRefusal {
  status: 400 | 403 | 404 | 409;
  message: string;
  template?: true;
}

const refusal = (status: CoachRefusal["status"], message: string) => ({
  status,
  message,
});

const template = (status: CoachRefusal["status"], message: string) => ({
  status,
  message,
  template: true as const,
});

const REPORT_EDIT = {
  "legacy-report": refusal(
    409,
    "Refused: this is a legacy report, which is read-only. Change it at its source and it arrives through the backfill.",
  ),
  "unknown-report": refusal(404, "No scores for that report"),
  "not-delivered": refusal(
    409,
    "Refused: the report is not delivered yet. Correct it through the review instead.",
  ),
  "unknown-dimension": refusal(400, "Unknown dimension"),
  "score-out-of-range": refusal(400, "A dimension score is 1 to 5, or null"),
  "memory-reinforcement-required": refusal(
    400,
    "Clearing the first-lesson flag needs a Memory Reinforcement score and rationale",
  ),
  "big-ideas-review-required": refusal(
    400,
    "Clearing the first-lesson flag needs the scorecard's Big Ideas review at open row: its value and a rating of STRONG, ON TARGET, NEEDS WORK or N/A",
  ),
  "empty-amendment": refusal(400, "The amendment changes nothing"),
  "empty-edit": refusal(
    400,
    "The edit changes nothing: give at least one improvement, different from the current ones",
  ),
  "in-flight": refusal(
    409,
    "Refused: the report is being delivered or re-scored. Correct it once that finishes, or amend it after delivery.",
  ),
  "revision-sending": refusal(
    409,
    "Refused: a revised copy of this report is being sent right now. Amend it again once that send finishes.",
  ),
  "partially-delivered": refusal(
    409,
    "Refused: the report is already open to its leader, or already emailed to some of its recipients, so it can no longer be corrected or edited. Its remaining sends are retried automatically. If one keeps failing, or a recipient has only a placeholder address, fix that recipient's address and requeue the report from the pipeline failures list. Once every recipient has it, amend it.",
  ),
  "already-delivered": refusal(
    409,
    "Refused: the report was already delivered. Amend it instead, which sends the leader a revised copy.",
  ),
};

const pick = <K extends keyof typeof REPORT_EDIT>(...codes: K[]) =>
  Object.fromEntries(codes.map((c) => [c, REPORT_EDIT[c]])) as Pick<
    typeof REPORT_EDIT,
    K
  >;

const UNKNOWN_LEADER = { "unknown-leader": refusal(404, "Leader not found") };
const INVALID_MONTH = {
  "invalid-month": refusal(400, "month must be YYYY-MM"),
};

const ROTATING_CLASS = {
  "invalid-address": refusal(400, EMAIL_RULE),
  "address-in-use": refusal(
    409,
    "That address is a leader's own address or another rotating class's group address",
  ),
  "no-leaders": refusal(400, "Name at least one roster leader who takes turns"),
  ...UNKNOWN_LEADER,
};

const UPLOAD_REQUEST = {
  "invalid-date": refusal(
    400,
    "The session date must be a date like 2026-10-02",
  ),
  "parallel-run": refusal(
    409,
    "Uploads open to leaders when the pipeline goes live. Until then an admin uploads a session for you.",
  ),
  "not-your-class": refusal(404, "That class is not one of yours"),
  "too-large": refusal(400, "The file is over 8 GB, the most an upload can be"),
  "not-video": refusal(
    400,
    "The file must be a video in MP4, MOV, WebM or MKV format. An audio-only file cannot be used, because a report needs video.",
  ),
  "date-in-future": refusal(
    400,
    "The session date is in the future: it must be today or earlier",
  ),
  "date-too-old": refusal(
    400,
    "The session date is more than 60 days ago, the furthest back an upload can be",
  ),
  "upload-exists": refusal(
    409,
    "A session was already uploaded for this class and date. An admin can replace it.",
  ),
  "already-recorded": refusal(
    409,
    "The recording bot already recorded this class on this date",
  ),
  "not-replaceable": refusal(
    409,
    "That upload's report was already delivered, so it cannot be replaced",
  ),
  ...UNKNOWN_LEADER,
};

const UPLOAD_COMPLETE = {
  "unknown-upload": refusal(404, "Upload not found"),
  "file-incomplete": refusal(
    409,
    "Not every part of the file has arrived: send the rest, then finish",
  ),
  "not-awaiting-file": refusal(409, "This upload is already finished"),
  "already-recorded": refusal(
    409,
    "The recording bot recorded this class on this date while the file was uploading, so the upload was not used",
  ),
};

const UNKNOWN_CLASS = { "unknown-class": refusal(404, "Class not found") };

const UNKNOWN_UPLOAD = { "unknown-upload": refusal(404, "Upload not found") };
const SUPERSEDED = refusal(
  409,
  "This is not the copy of record of its class meeting: only the copy of record is released, requeued, redelivered or re-shared",
);

const NOT_A_DUPLICATE = {
  "not-a-duplicate": refusal(404, "No likely duplicate waits on that session"),
};

const MONTHLY_REPORT = {
  "unknown-summary": refusal(404, "Monthly summary not found"),
};

export const COACH_REFUSALS = {
  "GET /coach/me": {
    "confirm-email": refusal(
      403,
      "Confirm your email to see your coaching reports: open the link we send to your address",
    ),
  },
  "POST /coach/admin/admins": {
    "no-verified-account": refusal(
      409,
      "No account with a confirmed email holds that address: the person signs up and confirms it first",
    ),
  },
  "DELETE /coach/admin/admins/:email": {
    "unknown-admin": refusal(404, "That address is not an admin"),
    "last-admin": refusal(409, "The last admin cannot be removed"),
  },
  "POST /coach/admin/identity-nudges": {
    "no-mailer": refusal(409, NO_MAILER),
  },
  "PUT /coach/admin/monthly-reports/:id": {
    ...MONTHLY_REPORT,
    "already-sent": refusal(
      409,
      "That summary was already sent, and a sent summary is kept as it was sent",
    ),
  },
  "POST /coach/admin/monthly-reports/:id/release": {
    ...MONTHLY_REPORT,
    "not-held": refusal(409, "That summary is not held"),
    "benchmark-name": refusal(
      409,
      "It still names the benchmark leader in another leader's summary: correct the text first",
    ),
    "parallel-run": refusal(
      409,
      "It was produced during the parallel run: it is kept for admins and never sent",
    ),
  },
  "POST /coach/admin/monthly-reports/produce": INVALID_MONTH,
  "POST /coach/uploads": UPLOAD_REQUEST,
  "POST /coach/admin/uploads": UPLOAD_REQUEST,
  "POST /coach/uploads/:id/complete": UPLOAD_COMPLETE,
  "POST /coach/admin/uploads/:id/complete": UPLOAD_COMPLETE,
  "POST /coach/uploads/:id/parts": UNKNOWN_UPLOAD,
  "POST /coach/admin/uploads/:id/parts": UNKNOWN_UPLOAD,
  "GET /coach/admin/uploads/classes": UNKNOWN_LEADER,
  "POST /coach/admin/duplicates/:sourceSessionId/dismiss": NOT_A_DUPLICATE,
  "POST /coach/admin/duplicates/:sourceSessionId/score": {
    ...NOT_A_DUPLICATE,
    "already-delivered": refusal(
      409,
      "The upload's report was already delivered, so the recording-bot session cannot replace it",
    ),
    "shown-to-leader": refusal(
      409,
      "A leader can already see the copy of record's report, so another copy cannot replace it",
    ),
    "notetaker-off": refusal(
      409,
      "The notetaker's copies cannot become the copy of record while the notetaker switch is off",
    ),
    "copy-of-record": refusal(
      409,
      "That copy is already the copy of record of its class meeting",
    ),
  },
  "POST /coach/admin/classes": UNKNOWN_LEADER,
  "PUT /coach/admin/classes/:id": UNKNOWN_CLASS,
  "POST /coach/admin/classes/:id/share-link": UNKNOWN_CLASS,
  "DELETE /coach/admin/classes/:id": UNKNOWN_CLASS,
  "POST /coach/admin/rotating-classes": ROTATING_CLASS,
  "PUT /coach/admin/rotating-classes/:id": {
    ...ROTATING_CLASS,
    "unknown-class": refusal(404, "Rotating class not found"),
  },
  "PUT /coach/admin/leaders/:id/rotating-only": UNKNOWN_LEADER,
  "GET /coach/admin/reports/:reportId/review": pick("unknown-report"),
  "POST /coach/admin/reports/:reportId/dimensions/:dimensionN": {
    "invalid-dimension": refusal(400, "A dimension is a whole number, 1 to 12"),
    ...pick(
      "legacy-report",
      "unknown-report",
      "unknown-dimension",
      "score-out-of-range",
      "memory-reinforcement-required",
      "in-flight",
      "partially-delivered",
      "already-delivered",
    ),
  },
  "PUT /coach/admin/reports/:reportId/first-lesson": pick(
    "legacy-report",
    "unknown-report",
    "score-out-of-range",
    "memory-reinforcement-required",
    "big-ideas-review-required",
    "in-flight",
    "partially-delivered",
    "already-delivered",
  ),
  "PUT /coach/admin/reports/:reportId/improvements": pick(
    "legacy-report",
    "unknown-report",
    "empty-edit",
    "in-flight",
    "partially-delivered",
    "already-delivered",
  ),
  "POST /coach/admin/reports/:reportId/amend": pick(
    "legacy-report",
    "unknown-report",
    "not-delivered",
    "empty-amendment",
    "unknown-dimension",
    "score-out-of-range",
    "memory-reinforcement-required",
    "big-ideas-review-required",
    "revision-sending",
  ),
  "POST /coach/admin/reports/:reportId/revision/send": {
    "no-revision": refusal(404, "That report has no revision"),
    "already-sent": refusal(409, "The latest revision was already sent"),
    "in-flight": refusal(409, "The revision is being sent by another request"),
    "no-mailer": refusal(409, NO_MAILER),
    "parallel-run": refusal(409, PARALLEL_RUN),
    "not-live": refusal(
      409,
      "The report is not live for the leader this revision was made for: it is held, not delivered, or re-attributed",
    ),
  },
  "POST /coach/admin/reports/:reportId/revision/requeue": {
    "nothing-to-requeue": refusal(
      404,
      "That report has no unsent revision with a send left unconfirmed, or its send is still in flight",
    ),
  },
  "POST /coach/admin/leaders/:id/not-teaching": UNKNOWN_LEADER,
  "DELETE /coach/admin/leaders/:id/not-teaching": UNKNOWN_LEADER,
  "POST /coach/admin/reports/:reportId/release": {
    "not-held": refusal(404, "No report held for review"),
    superseded: SUPERSEDED,
    "parallel-run-session": refusal(409, PARALLEL_RUN_SESSION),
    "no-mailer": refusal(409, NO_MAILER),
    "parallel-run": refusal(409, PARALLEL_RUN),
  },
  "POST /coach/admin/pipeline-failures/:sourceSessionId/requeue": {
    "parallel-run-session": refusal(409, PARALLEL_RUN_SESSION),
    superseded: SUPERSEDED,
    "not-parked": refusal(404, "No parked session"),
  },
  "POST /coach/admin/reshares/:sourceSessionId/send": {
    superseded: SUPERSEDED,
    "parallel-run": refusal(409, PARALLEL_RUN),
    "parallel-run-session": refusal(409, PARALLEL_RUN_SESSION),
    "unknown-session": refusal(404, "Session not found"),
    "not-pending": refusal(
      409,
      "This session has no pending re-share request: its recording was retrieved, or retrieval has not run out of attempts",
    ),
    "already-asked": refusal(
      409,
      "The leader was already asked to re-share this recording",
    ),
    "no-leader-address": refusal(
      409,
      "The session's leader has no address on the roster",
    ),
    "placeholder-address": refusal(
      409,
      "The session's leader has only a placeholder address: set their real address first",
    ),
    "group-address": refusal(
      409,
      "The session's leader has only their rotating class's group address, which is never sent to: set their own address first",
    ),
    "send-failed": refusal(
      400,
      "The mail service did not accept the request: try again",
    ),
  },
  "POST /coach/admin/reshares/:sourceSessionId/resolve": {
    "not-pending": refusal(404, "No pending re-share request"),
  },
  "GET /coach/admin/coaches/:id/reports/summary": {
    "unknown-leader": refusal(404, "Coach not found"),
  },
  "GET /coach/admin/coaches/:id/reports/:reportId": {
    "unknown-report": refusal(404, "Session not found"),
  },
  "GET /coach/admin/coaches/:id/trends": {
    "unknown-leader": refusal(404, "Coach not found"),
  },
  "GET /coach/admin/coaches/:id/monthly-summary": {
    ...INVALID_MONTH,
    "unknown-leader": refusal(404, "Coach not found"),
  },
  "POST /coach/admin/leaders": {
    "invalid-address": refusal(400, EMAIL_RULE),
    "slug-taken": template(
      409,
      'Another leader already uses the id "<slug>". Enter a different name.',
    ),
    "no-slug": refusal(400, "Enter a name with at least one letter or digit"),
    "keyword-conflict": template(
      409,
      'Name refused: it contains "<keyword>", a keyword of <leader>. Their sessions would be routed to that leader. Enter a different name or change that leader\'s keywords first.',
    ),
    "email-taken": refusal(409, "That email is already a leader"),
    "group-address": refusal(
      409,
      "That is a rotating class's group address, which is never a leader's own address",
    ),
  },
  "GET /coach/admin/leaders/:id/attribution": UNKNOWN_LEADER,
  "PUT /coach/admin/leaders/:id/attribution": {
    "keyword-too-short": refusal(
      400,
      "Each title keyword needs at least three characters",
    ),
    "invalid-alternate-address": template(
      400,
      `Alternate address "<address>": ${EMAIL_RULE}`,
    ),
    "keyword-conflict": template(
      409,
      'Keywords refused: "<keyword>" is inside the name of <leader>; "<keyword>" is inside a keyword of <leader>',
    ),
    ...UNKNOWN_LEADER,
  },
  "POST /coach/confirm-address/describe": {
    "invalid-link": refusal(404, "This confirmation link is not valid"),
  },
  "POST /coach/confirm-address": {
    "invalid-link": refusal(404, "This confirmation link is not valid"),
    expired: refusal(
      409,
      "This confirmation link has expired. Ask your program admin to send a new one.",
    ),
    superseded: refusal(
      409,
      "A newer address change replaced this one. Use the most recent confirmation email.",
    ),
    "already-confirmed": refusal(
      409,
      "This address change was already confirmed",
    ),
    taken: refusal(
      409,
      "Another leader already uses that address, so the change was not made. Your program admin has been shown why.",
    ),
  },
  "PUT /coach/admin/leaders/:id/email": {
    "invalid-address": refusal(400, EMAIL_RULE),
    taken: refusal(409, "Another leader already uses that address"),
    "group-address": refusal(
      409,
      "That is a rotating class's group address, which is never a leader's own address",
    ),
    "confirm-required": refusal(
      409,
      "This is the benchmark leader, whose address receives every leader's reports: send confirm: true to change it",
    ),
    ...UNKNOWN_LEADER,
  },
  "POST /coach/admin/sessions/:sourceSessionId/attribute": {
    ...UNKNOWN_LEADER,
    "unknown-session": refusal(404, "Session not found"),
    "attribution-changed": refusal(
      409,
      "The session's leader changed since this list was loaded; reload it and assign again",
    ),
    "already-assigned": refusal(
      409,
      "The session is already assigned to that leader",
    ),
    "in-flight": refusal(
      409,
      "The session's report is being delivered right now; try again shortly",
    ),
  },
  "PUT /coach/admin/coaches/:id/reports/:reportId/recording": {
    "invalid-link": refusal(400, "Enter a valid http(s) link"),
    "unknown-report": refusal(404, "Session not found"),
  },
  "POST /coach/admin/coaches/:id/reports/:reportId/notes": {
    "empty-note": refusal(400, "Note cannot be empty"),
    "unknown-report": refusal(404, "Session not found"),
    held: refusal(
      409,
      "This report is held from its leader, so a note would email them about a report they cannot open. Release it first.",
    ),
  },
  "GET /coach/admin/monthly": INVALID_MONTH,
} satisfies Record<string, Record<string, CoachRefusal>>;

export type CoachRefusalRoute = keyof typeof COACH_REFUSALS;

export const RotatingClassSchema = t.Object({
  id: t.Number(),
  name: t.String(),
  groupEmail: t.String(),
  titleMatch: t.Array(t.String()),
  leaders: t.Array(
    t.Object({ id: t.String(), name: t.String(), rotatingOnly: t.Boolean() }),
  ),
});

export const RotatingClassBodySchema = t.Object({
  name: t.String({ minLength: 1, maxLength: 200 }),
  groupEmail: t.String({ maxLength: 254 }),
  titleMatch: t.Array(t.String({ minLength: 3, maxLength: 100 }), {
    maxItems: 50,
  }),
  leaders: t.Array(t.String({ maxLength: 200 }), { maxItems: 50 }),
});

export const UploadClassSchema = t.Object({
  key: t.String(),
  name: t.String(),
  kind: t.Union([
    t.Literal("registered"),
    t.Literal("rotating"),
    t.Literal("group"),
  ]),
});

export const UploadRequestBodySchema = t.Object({
  classKey: t.String({ maxLength: 200 }),
  sessionDate: t.String({ maxLength: 10 }),
  title: t.Optional(t.Union([t.String({ maxLength: 80 }), t.Null()])),
  fileName: t.String({ minLength: 1, maxLength: 255 }),
  fileBytes: t.Integer(),
  contentType: t.String({ maxLength: 100 }),
});

export const UploadPartsSchema = t.Object({
  uploadId: t.String(),
  partBytes: t.Number(),
  parts: t.Array(t.Object({ partNumber: t.Number(), url: t.String() })),
  expiresAt: t.String(),
});

export const UploadViewSchema = t.Object({
  id: t.String(),
  coachId: t.String(),
  classKey: t.String(),
  className: t.String(),
  sessionDate: t.String(),
  title: t.Union([t.String(), t.Null()]),
  status: t.Union([
    t.Literal("uploading"),
    t.Literal("processing"),
    t.Literal("held"),
    t.Literal("waiting-for-admin"),
    t.Literal("attributed-elsewhere"),
    t.Literal("ready"),
    t.Literal("failed"),
  ]),
  reason: t.Union([t.String(), t.Null()]),
  reportId: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
});

export const LikelyDuplicateSchema = t.Object({
  sourceSessionId: t.String(),
  source: t.Union([
    t.Literal("bot"),
    t.Literal("upload"),
    t.Literal("notetaker"),
  ]),
  coachId: t.Union([t.String(), t.Null()]),
  classKey: t.Union([t.String(), t.Null()]),
  title: t.String(),
  sessionDate: t.String(),
  duplicateOf: t.Union([t.String(), t.Null()]),
  against: t.Union([
    t.Literal("upload"),
    t.Literal("host-report"),
    t.Literal("another-copy"),
  ]),
  canScoreInstead: t.Boolean(),
  canDismiss: t.Boolean(),
});

const monthlyReportRow = {
  month: t.String(),
  state: t.Union([
    t.Literal("held"),
    t.Literal("pending"),
    t.Literal("sending"),
    t.Literal("sent"),
    t.Literal("parallel-run"),
  ]),
  holdReason: t.Union([t.String(), t.Null()]),
  skipped: t.Array(t.String()),
};

export const MonthlyReportRowSchema = t.Union([
  t.Object({
    id: t.Number(),
    kind: t.Literal("leader"),
    coachId: t.String(),
    ...monthlyReportRow,
    summary: LeaderMonthlySummarySchema,
  }),
  t.Object({
    id: t.Number(),
    kind: t.Literal("program"),
    coachId: t.Null(),
    ...monthlyReportRow,
    summary: ProgramReportSchema,
  }),
]);

export const MonthlyReportEditSchema = t.Object({
  strengths: t.Optional(
    t.Array(t.Object({ text: t.String(), session: t.String() }), {
      maxItems: 10,
    }),
  ),
  growth: t.Optional(
    t.Array(t.Object({ text: t.String(), session: t.String() }), {
      maxItems: 10,
    }),
  ),
  trends: t.Optional(t.Array(t.String({ maxLength: 4000 }), { maxItems: 10 })),
  conversationGuide: t.Optional(
    t.Array(t.Object({ label: t.String(), q: t.String() }), { maxItems: 10 }),
  ),
  focusGoals: t.Optional(
    t.Array(t.String({ maxLength: 1000 }), { maxItems: 5 }),
  ),
  insights: t.Optional(t.Record(t.String(), t.String({ maxLength: 4000 }))),
  executiveSummary: t.Optional(
    t.Array(t.String({ maxLength: 4000 }), { maxItems: 5 }),
  ),
  initiatives: t.Optional(
    t.Array(t.String({ maxLength: 2000 }), {
      maxItems: MONTHLY_INITIATIVES_MAX,
    }),
  ),
  snapshots: t.Optional(t.Record(t.String(), t.String({ maxLength: 4000 }))),
});

export const IdentityAuditSchema = t.Object({
  entries: t.Array(
    t.Object({
      kind: t.Union([t.Literal("leader"), t.Literal("admin")]),
      id: t.Union([t.String(), t.Null()]),
      email: t.String(),
      account: t.Union([
        t.Literal("none"),
        t.Literal("unverified"),
        t.Literal("verified"),
      ]),
      bound: t.Boolean(),
    }),
  ),
  atRisk: t.Number(),
});

// A class's recordings page, as anyone with its link sees it (D33).
export const PublicClassPageSchema = t.Object({
  className: t.String(),
  timeZone: t.Union([t.String(), t.Null()]),
  recordings: t.Array(
    t.Object({
      id: t.String(),
      startedAt: t.String(),
      durationS: t.Union([t.Number(), t.Null()]),
    }),
  ),
});
