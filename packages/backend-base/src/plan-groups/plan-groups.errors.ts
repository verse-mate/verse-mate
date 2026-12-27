import { UnreportedError } from "../common/errors";

type RefusalCode =
  | "FEATURE_DISABLED"
  | "START_DATE_OUT_OF_RANGE"
  | "ALREADY_SHARED"
  | "PLAN_OVER"
  | "NOT_THE_HOST"
  | "INVITE_UNAVAILABLE"
  | "GROUP_FULL"
  | "IN_ANOTHER_GROUP"
  | "NOT_A_MEMBER"
  | "SHARED_DATES";

const REFUSALS: Record<RefusalCode, [number, string]> = {
  FEATURE_DISABLED: [
    403,
    "Reading with friends is not available on this account yet",
  ],
  START_DATE_OUT_OF_RANGE: [
    400,
    "Pick a first day from today to 14 days ahead",
  ],
  ALREADY_SHARED: [409, "You are already reading this plan with friends"],
  PLAN_OVER: [409, "The last day of this plan has passed"],
  NOT_THE_HOST: [403, "Only the person who started this plan can do that"],
  INVITE_UNAVAILABLE: [404, "This invitation is no longer available"],
  GROUP_FULL: [409, "This group is full"],
  IN_ANOTHER_GROUP: [
    409,
    "You are reading this plan with other friends. Leave that group first",
  ],
  NOT_A_MEMBER: [409, "You are not in this shared plan"],
  SHARED_DATES: [409, "The dates of this plan belong to everyone reading it"],
};

export class GroupRefusal extends UnreportedError {
  status: number;
  code: RefusalCode;

  constructor(code: RefusalCode, details?: Record<string, unknown>) {
    const [status, message] = REFUSALS[code];
    super(message, details);
    this.status = status;
    this.code = code;
  }
}
