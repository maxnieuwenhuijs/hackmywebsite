/** What a worker form gets back from its server action. A new token is in here exactly once. */
export type WorkerActionState = {
  ok: boolean;
  message: string;
  /** The plain token. Shown once, never stored. */
  token?: string;
  worker?: string;
} | null;
