interface LongRequest {
  request: Request;
  server?: { timeout(request: Request, seconds: number): void } | null;
}

export const noTimeLimit = ({ request, server }: LongRequest) => {
  server?.timeout(request, 0);
};
