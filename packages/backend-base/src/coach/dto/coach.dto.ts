import { t } from "elysia";

/** Body for PUT /coach/zoom-link. Empty string clears the link; a non-empty
 *  value must be an http(s) URL (Zoom / Meet / Teams are all just URLs). */
export const UpdateZoomLinkDto = t.Object({
  zoomLink: t.String({ maxLength: 2048 }),
});

export type UpdateZoomLinkDto = typeof UpdateZoomLinkDto.static;

/** Body for PUT /coach/affiliated-church. Empty string clears the value; any
 *  non-empty value is a free-form church name. */
export const UpdateAffiliatedChurchDto = t.Object({
  affiliatedChurch: t.String({ maxLength: 200 }),
});

export type UpdateAffiliatedChurchDto = typeof UpdateAffiliatedChurchDto.static;

/** Body for PUT /coach/bible-coach. Empty string clears the selection (the
 *  portal then defaults to Bryan Bailey); any non-empty value is the chosen
 *  coach's display name. */
export const UpdateBibleCoachDto = t.Object({
  bibleCoach: t.String({ maxLength: 200 }),
});

export type UpdateBibleCoachDto = typeof UpdateBibleCoachDto.static;

/** Allowed recurrence keywords for a class. */
export const CLASS_RECURRENCES = [
  "none",
  "daily",
  "weekly",
  "biweekly",
  "monthly",
] as const;

export type ClassRecurrence = (typeof CLASS_RECURRENCES)[number];

/** Body for POST / PUT /coach/classes. `classDate` is an ISO yyyy-mm-dd string
 *  or empty (no pinned date); `zoomLink` is empty or a well-formed http(s) URL
 *  (validated in the plugin so the message matches the zoom-link route).
 *  `startTime` (HH:MM, 24-hour) and `timeZone` (IANA) are empty until set;
 *  the notetaker needs both, and the date, to join. Optional so a client that
 *  predates them keeps working; `notetaker` then defaults to true. */
const CLASS_BODY = {
  name: t.String({ minLength: 1, maxLength: 200 }),
  classDate: t.String({ maxLength: 10 }),
  recurrence: t.Union(CLASS_RECURRENCES.map((r) => t.Literal(r))),
  zoomLink: t.String({ maxLength: 2048 }),
  startTime: t.Optional(t.String({ maxLength: 5 })),
  timeZone: t.Optional(t.String({ maxLength: 64 })),
  notetaker: t.Optional(t.Boolean()),
};

export const CoachClassDto = t.Object({
  ...CLASS_BODY,
  // POST: the notetaker first creates the class's Zoom meeting in the coach's
  // connected account and the class takes its link (notetaker D31).
  createZoomMeeting: t.Optional(t.Boolean()),
  // PUT: the class's Zoom meeting, in the coach's account, is rescheduled too.
  syncZoom: t.Optional(t.Boolean()),
});

export type CoachClassDto = typeof CoachClassDto.static;

/** Body for POST /coach/admin/classes: a class for the roster leader `coachId`. */
export const AdminCoachClassDto = t.Object({
  ...CLASS_BODY,
  coachId: t.String({ minLength: 1, maxLength: 200 }),
});

export type AdminCoachClassDto = typeof AdminCoachClassDto.static;

/** Body for POST /coach/admin/leaders. `email` is required; name/group/coach
 *  are optional (name is derived from the email when omitted). */
export const AddLeaderDto = t.Object({
  email: t.String({ minLength: 3, maxLength: 320 }),
  name: t.Optional(t.String({ maxLength: 200 })),
  group: t.Optional(t.String({ maxLength: 200 })),
  coachName: t.Optional(t.String({ maxLength: 200 })),
});

export type AddLeaderDto = typeof AddLeaderDto.static;

/** Body for PUT /coach/admin/coaches/:id/reports/:reportId/recording. Empty
 *  string clears the link; a non-empty value must be an http(s) URL. */
export const UpdateRecordingLinkDto = t.Object({
  recordingUrl: t.String({ maxLength: 2048 }),
});

export type UpdateRecordingLinkDto = typeof UpdateRecordingLinkDto.static;

/** Body for POST /coach/admin/coaches/:id/reports/:reportId/notes. */
export const AddNoteDto = t.Object({
  body: t.String({ minLength: 1, maxLength: 8000 }),
});

export type AddNoteDto = typeof AddNoteDto.static;
