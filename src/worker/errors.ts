export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail?: string;

  constructor(status: number, code: string, title = 'Request error', detail?: string) {
    super(detail ?? title);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = detail;
  }

  toProblem(): Record<string, unknown> {
    const problem: Record<string, unknown> = {
      type: 'about:blank',
      title: this.title,
      status: this.status,
    };
    if (this.detail !== undefined) problem.detail = this.detail;
    if (this.code) problem.code = this.code;
    return problem;
  }
}

export function problemResponse(error: ApiError): Response {
  return new Response(JSON.stringify(error.toProblem()), {
    status: error.status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

export function problemJson(error: ApiError): Record<string, unknown> {
  return error.toProblem();
}
