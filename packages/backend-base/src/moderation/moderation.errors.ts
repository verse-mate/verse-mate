import { UnreportedError } from "../common/errors";

type RefusalCode =
  | "TERMS_REQUIRED"
  | "COMMENT_REFUSED"
  | "COMMENT_HELP"
  | "COMMENTING_STOPPED"
  | "TOO_MANY";

const REFUSALS: Record<RefusalCode, [number, string]> = {
  TERMS_REQUIRED: [403, "Agree to the current terms before commenting"],
  COMMENT_REFUSED: [422, "This comment cannot be published"],
  COMMENT_HELP: [422, "This comment was not published"],
  COMMENTING_STOPPED: [403, "Commenting is turned off for this account"],
  TOO_MANY: [429, "Too many in a short time, please try again later"],
};

export class Refusal extends UnreportedError {
  status: number;
  code: RefusalCode;

  constructor(code: RefusalCode, details?: Record<string, unknown>) {
    const [status, message] = REFUSALS[code];
    super(message, details);
    this.status = status;
    this.code = code;
  }
}

export class InvalidRequest extends UnreportedError {
  status = 400;
  code = "VALIDATION_ERROR";
}
