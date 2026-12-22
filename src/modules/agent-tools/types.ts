/**
 * Agent tool foundation (Phase 1) — contracts only.
 *
 * A tool is a named, typed operation over an existing API route. The bot never reaches the
 * database, the ORM or the HTTP server directly: a call re-runs the same permission chain the
 * route runs and is recorded in exactly one audit line.
 *
 * Nothing in this module changes an existing route, permission helper or behaviour. The whole
 * surface is additive and inert until AGENT_TOOLS_P1 is switched on.
 */

/** HTTP methods a tool may wrap. `POST` is a write and needs a shift and the token's write grant. */
export type AgentToolMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * One permission check, mirroring the check the wrapped route performs in its own handler.
 * Checks are applied in order, so a route that requires page access and then branch operation
 * access is modelled as two entries in that same order.
 */
export type AgentToolCheck =
  | { readonly kind: 'tenant_session' }
  | { readonly kind: 'session' }
  | { readonly kind: 'authenticated' }
  | { readonly kind: 'authenticated_branch' }
  | { readonly kind: 'page'; readonly pagePath: string }
  | { readonly kind: 'admin' }
  | { readonly kind: 'super_admin' }
  | { readonly kind: 'active_branch' }
  | { readonly kind: 'branch_operation' }
  | { readonly kind: 'branch_admin' };

/** How far a tool's data reaches. Used for the audit line and for future scoping decisions. */
export type AgentToolScope = 'session' | 'tenant' | 'branch';

export type AgentToolInputType = 'string' | 'integer' | 'date' | 'enum' | 'boolean';

export type AgentToolInputField = {
  readonly name: string;
  readonly type: AgentToolInputType;
  readonly required: boolean;
  readonly description: string;
  /** Allowed values for `enum` fields. The first entry is the canonical form. */
  readonly enumValues?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  /** Maximum accepted length for string-ish values. Defaults to 128. */
  readonly maxLength?: number;
};

/** How a tool changes the world. Phase 1 ships reads only; `write` exists so the audit policy has a
 * place to stand when the first mutating tool is added. */
export type AgentToolRisk = 'read' | 'write';

export type AgentToolDefinition = {
  /** Stable snake_case name the bot calls. Never renamed once shipped. */
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly method: AgentToolMethod;
  /** Route the tool wraps, exactly as the app exposes it. */
  readonly routePath: string;
  /** Module specifier of the route handler, used by the loader map. */
  readonly routeModule: string;
  /** Path parameters in route order, e.g. `[id]`. */
  readonly pathParams: readonly AgentToolInputField[];
  /** Query parameters the tool accepts. Anything else is rejected. */
  readonly query: readonly AgentToolInputField[];
  /** JSON body fields a `POST`/`PATCH` tool accepts. Absent on reads. */
  readonly body?: readonly AgentToolInputField[];
  /** Builds the route body from the validated fields when the route wants a shape the validator
   * cannot express (nested objects, arrays). Absent for the flat case. */
  readonly bodyMap?: (values: Readonly<Record<string, string>>) => Record<string, unknown>;
  /**
   * Work the tool does before its route runs: resolving a name or a phone number into the id the
   * route wants, for example. It receives the validated fields and may add to them. It runs under
   * the same minted identity as the route call, after the shift and branch gates, so anything it
   * looks up or creates is the same person's.
   */
  readonly prepare?: (
    values: Readonly<Record<string, string>>,
    ctx: AgentToolPrepareContext,
  ) => Promise<Readonly<Record<string, string>>>;
  /**
   * A write that must not run until the owner says so in writing: money, price, permission or
   * delete. The bridge refuses it unless the token names it in `approvedWrites`.
   */
  readonly requiresApproval?: boolean;
  /**
   * Whether the write must name an open shift. Defaults to true. Only a tool whose route has no
   * shift gate at all may set false, and only for something that is not money: the POS itself
   * creates bookings without a shift, and the bridge cannot open one for itself (opening a shift is
   * itself a write), so requiring one would make "book from the phone" impossible outside a shift.
   */
  readonly shiftRequired?: boolean;
  /**
   * Admin only. The bridge refuses the call unless the identity it mints for the token is an admin,
   * so a token that runs as branch staff cannot reach it however its tool list is edited. These
   * tools also sit in a scope no assistant turn is offered, so they stay out of the UI.
   */
  readonly serviceAdminOnly?: boolean;
  /**
   * The tool's route honours a `dryRun: true` body field: it validates, computes the before/after it
   * would produce, and writes nothing. The bridge lets a dry run past the approval gate and the open
   * shift gate, because a dry run commits nothing; the audit row records it either way.
   */
  readonly dryRunSupported?: boolean;
  /**
   * Fields whose value must never reach an audit row or a log line: a password, a token, a key.
   *
   * The bridge replaces each of them with `***REDACTED***` before it hashes the arguments, so the
   * audit trail can still prove two calls carried the same non-secret input without keeping a
   * crackable fingerprint of the secret. A tool that sets this must also be the only thing that
   * sees the value: it is passed to the route and to nothing else.
   */
  readonly secretFields?: readonly string[];
  /** Checks applied in order before the route handler runs. */
  readonly checks: readonly AgentToolCheck[];
  readonly scope: AgentToolScope;
  readonly risk: AgentToolRisk;
  /** Why the bot has this tool. */
  readonly useCase: string;
};

/**
 * The signature every wrapped route handler must satisfy once adapted by `routeLoaders`.
 * The adapter normalises each route's own parameter type into this shape.
 */
export type AgentToolRouteInvoker = (
  request: import('next/server').NextRequest,
  params: Readonly<Record<string, string>>,
) => Promise<Response>;

export type AgentToolRouteModule = {
  readonly GET?: AgentToolRouteInvoker;
  readonly POST?: AgentToolRouteInvoker;
  readonly PATCH?: AgentToolRouteInvoker;
  readonly PUT?: AgentToolRouteInvoker;
  readonly DELETE?: AgentToolRouteInvoker;
};

/** One internal call a `prepare` step may make, over the same loopback and session as the tool. */
export type AgentToolPrepareCall = (input: {
  readonly path: string;
  readonly method?: AgentToolMethod;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}) => Promise<{ readonly status: number; readonly data: unknown }>;

export type AgentToolPrepareContext = {
  readonly tenantId: string;
  readonly branchId: number;
  readonly userId: number;
  /** The validated path parameters, so a prepare step can look up the record it is about. */
  readonly pathParams: Readonly<Record<string, string>>;
  readonly call: AgentToolPrepareCall;
};

export const AGENT_TOOL_CATALOG_VERSION = 1;

/** Mirrors MAX_AI_TOOL_CALLS_PER_TURN in the messaging read-tool registry. */
export const MAX_AGENT_TOOL_CALLS_PER_TURN = 3;
