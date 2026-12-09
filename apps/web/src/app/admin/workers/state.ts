/**
 * What a worker form gets back from its server action: a code and its values, put into words by
 * the form in the reader's language (messages admin.workerForms.result). A new token is in here
 * exactly once.
 */
export type WorkerResultCode =
  | "name-invalid"
  | "egress-ip"
  | "egress-range"
  | "egress-outside"
  | "pepper-register"
  | "name-taken"
  | "address-taken"
  | "registered"
  | "missing"
  | "pepper"
  | "rotated";

export type WorkerActionState = {
  ok: boolean;
  code: WorkerResultCode;
  /** The values of the message: worker names and an address, never free text from the form. */
  values?: Record<string, string>;
  /** The plain token. Shown once, never stored. */
  token?: string;
  worker?: string;
} | null;
